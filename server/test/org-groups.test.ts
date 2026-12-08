import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * Org chart groups over REST and through the real database (harness.ts). Groups are cosmetic
 * (shared/validation/Org.ts): the endpoint tests prove the writes and their refusals, one test
 * proves a group changes nothing an agent is told or may do.
 */

let h: Harness;

beforeAll(async () => {
  h = await startHarness({ measureTokens: async (texts) => texts.map((text) => text.length) });
});

afterAll(async () => {
  await h.stop();
});

const newAgents = async (user: number, names: Array<string>): Promise<Array<number>> => {
  const { default: Agent } = await import('../database/models/Agent');
  const made = await Agent.bulkCreate(
    names.map((name) => ({
      userId: user,
      name,
      description: null,
      definition: `You are ${name}.`,
      defaultModel: 'haiku' as const,
      defaultEffort: 'low' as const,
    })),
  );
  return made.map((agent) => Number(agent.id));
};

interface Chart {
  user: number;
  agents: Array<number>;
  seats: Array<number>;
}

// A user with three seats, in agent order.
const chartOf = async (): Promise<Chart> => {
  const user = await h.newUser();
  const agents = await newAgents(user, ['Chief', 'Lead', 'Worker']);
  const seats: Array<number> = [];
  for (const agentId of agents) {
    seats.push((await h.api(user, 'POST', '/api/v1/org/seats', { agentId })).json.id as number);
  }
  return { user, agents, seats };
};

const groupsOf = async (user: number): Promise<Array<{ id: number; name: string }>> =>
  (await h.api(user, 'GET', '/api/v1/org')).json.groups;

const groupIdsOf = async (user: number): Promise<Array<number | null>> =>
  (await h.api(user, 'GET', '/api/v1/org')).json.seats.map(
    (seat: { groupId: number | null }) => seat.groupId,
  );

describe('org chart groups over REST', () => {
  // Medium tier. Bug caught: a create or rename that answers anything but the full row (the client
  // swaps it in with no refetch), a name not trimmed, a duplicate let in ignoring case, an empty or
  // 61-character name let in or refused without naming why, a delete that leaves seats pointing
  // at the group or deletes them, a group missing from GET /org.
  test('creates, renames and deletes a group, refusing a duplicate name, and a delete ungroups', async () => {
    const { user, seats } = await chartOf();
    const created = await h.api(user, 'POST', '/api/v1/org/groups', { name: '  Software  ' });
    expect(created.status).toBe(201);
    expect(created.json).toMatchObject({ name: 'Software' });
    const groupId = created.json.id as number;
    expect(await groupsOf(user)).toMatchObject([{ id: groupId, name: 'Software' }]);

    const duplicate = await h.api(user, 'POST', '/api/v1/org/groups', { name: 'SOFTWARE' });
    expect([duplicate.status, duplicate.json.error]).toEqual([
      409,
      'A group named "SOFTWARE" already exists (names are compared ignoring case)',
    ]);
    for (const name of ['   ', 'x'.repeat(61)]) {
      expect((await h.api(user, 'POST', '/api/v1/org/groups', { name })).status).toBe(400);
    }
    const other = await h.api(user, 'POST', '/api/v1/org/groups', { name: 'Gaming' });
    const clash = await h.api(user, 'PATCH', `/api/v1/org/groups/${other.json.id}`, {
      name: 'software',
    });
    expect(clash.status).toBe(409);

    const renamed = await h.api(user, 'PATCH', `/api/v1/org/groups/${groupId}`, {
      name: 'software',
    });
    expect([renamed.status, renamed.json.id, renamed.json.name]).toEqual([
      200,
      groupId,
      'software',
    ]);

    await h.api(user, 'POST', '/api/v1/org/groups/assign', { seatIds: seats, groupId });
    const deleted = await h.api(user, 'DELETE', `/api/v1/org/groups/${groupId}`);
    expect([deleted.status, deleted.json]).toEqual([200, { agents: [] }]);
    expect(await groupIdsOf(user)).toEqual([null, null, null]);
    expect(await groupsOf(user)).toMatchObject([{ id: other.json.id }]);
    expect((await h.api(user, 'DELETE', `/api/v1/org/groups/${groupId}`)).status).toBe(404);
  });

  // Medium tier. Bug caught: a bulk assign that answers anything but the updated seat rows, applies
  // part of the seats when one is bad, leaves a seat in two groups (a move must replace), or cannot
  // take seats out of every group with null.
  test('assigns many seats at once, moves them, and assigns to none', async () => {
    const { user, seats } = await chartOf();
    const [first, second, third] = seats;
    const software = (await h.api(user, 'POST', '/api/v1/org/groups', { name: 'Software' })).json
      .id as number;
    const gaming = (await h.api(user, 'POST', '/api/v1/org/groups', { name: 'Gaming' })).json
      .id as number;

    const into = await h.api(user, 'POST', '/api/v1/org/groups/assign', {
      seatIds: [third, first],
      groupId: software,
    });
    expect(into.status).toBe(200);
    expect(into.json.seats).toMatchObject([
      { id: first, groupId: software },
      { id: third, groupId: software },
    ]);
    expect(await groupIdsOf(user)).toEqual([software, null, software]);

    const moved = await h.api(user, 'POST', '/api/v1/org/groups/assign', {
      seatIds: [first, second],
      groupId: gaming,
    });
    expect(moved.json.seats).toMatchObject([
      { id: first, groupId: gaming },
      { id: second, groupId: gaming },
    ]);
    expect(await groupIdsOf(user)).toEqual([gaming, gaming, software]);

    const none = await h.api(user, 'POST', '/api/v1/org/groups/assign', {
      seatIds: [first, third],
      groupId: null,
    });
    expect(none.json.seats).toMatchObject([
      { id: first, groupId: null },
      { id: third, groupId: null },
    ]);
    expect(await groupIdsOf(user)).toEqual([null, gaming, null]);

    const unknown = await h.api(user, 'POST', '/api/v1/org/groups/assign', {
      seatIds: [first, 999_999_999],
      groupId: software,
    });
    expect([unknown.status, unknown.json.error]).toEqual([404, 'No such seat: 999999999']);
    expect(await groupIdsOf(user)).toEqual([null, gaming, null]);
  });

  // High tier (one user's data out of another's reach). Bug caught: another user's group or seat
  // read, renamed, deleted or assigned (the request answering differently from one for a row that
  // does not exist, or half applied), or a name taken for one user blocking another's.
  test("keeps one user's groups and seats out of another's reach", async () => {
    const mine = await chartOf();
    const theirs = await chartOf();
    const group = (await h.api(mine.user, 'POST', '/api/v1/org/groups', { name: 'Software' })).json
      .id as number;
    const [mineFirst = 0] = mine.seats;
    const [theirFirst = 0] = theirs.seats;

    expect(await groupsOf(theirs.user)).toEqual([]);
    expect(
      (await h.api(theirs.user, 'POST', '/api/v1/org/groups', { name: 'software' })).status,
    ).toBe(201);

    const attempts: Array<[string, string, unknown, string]> = [
      ['PATCH', `/api/v1/org/groups/${group}`, { name: 'Mine now' }, `No such group: ${group}`],
      ['DELETE', `/api/v1/org/groups/${group}`, undefined, `No such group: ${group}`],
      [
        'POST',
        '/api/v1/org/groups/assign',
        { seatIds: [theirFirst], groupId: group },
        `No such group: ${group}`,
      ],
      [
        'POST',
        '/api/v1/org/groups/assign',
        { seatIds: [theirFirst, mineFirst], groupId: null },
        `No such seat: ${mineFirst}`,
      ],
    ];
    for (const [method, path, body, error] of attempts) {
      const answer = await h.api(theirs.user, method, path, body);
      expect([method, path, answer.status, answer.json.error]).toEqual([method, path, 404, error]);
    }
    expect(await groupsOf(mine.user)).toMatchObject([{ id: group, name: 'Software' }]);
    expect(await groupIdsOf(theirs.user)).toEqual([null, null, null]);
  });
});

describe('a group is cosmetic', () => {
  // High tier (what an agent is told and may do). Bug caught: a group leaking into the hub-added
  // line context an agent's session starts with, into the hub tools its lines grant, or into whom
  // it may dispatch or consult, so a purely visual box would change an agent's behaviour.
  test('putting seats in a group changes no line context, hub tool or reach', async () => {
    const { user, agents, seats } = await chartOf();
    const [chief = 0, lead = 0, worker = 0] = seats;
    for (const [from, to, kind] of [
      [chief, lead, 'delegate'],
      [lead, worker, 'delegate'],
      [chief, worker, 'consult'],
    ] as const) {
      expect(
        (await h.api(user, 'POST', '/api/v1/org/lines', { fromSeatId: from, toSeatId: to, kind }))
          .status,
      ).toBe(201);
    }
    expect((await h.api(user, 'POST', '/api/v1/org/owner-lines', { seatId: chief })).status).toBe(
      201,
    );

    const { buildLineContext } = await import('../modules/claude/context/lineContext');
    const { consultReach, delegateReach, grantedHubTools } = await import('../modules/org/reach');
    const told = async (): Promise<unknown> =>
      Promise.all(
        agents.map(async (id) => ({
          context: await buildLineContext({ id, userId: user }),
          delegates: await delegateReach(user, id),
          consults: await consultReach(user, id),
          tools: await grantedHubTools(user, id, null),
        })),
      );
    const before = await told();
    expect(JSON.stringify(before)).toContain('Agents you can dispatch');

    const group = (await h.api(user, 'POST', '/api/v1/org/groups', { name: 'Software' })).json
      .id as number;
    await h.api(user, 'POST', '/api/v1/org/groups/assign', {
      seatIds: [chief, lead],
      groupId: group,
    });
    expect(await told()).toEqual(before);
    expect(JSON.stringify(await told())).not.toContain('Software');
  });
});
