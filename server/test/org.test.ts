import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * /api/v1/org through the real HTTP layer and database (harness.ts). The line rules themselves are
 * the checker's table (shared/utils/orgChart.test.ts); here, that the routes apply them to the
 * caller's own chart under its lock, answer each write with the full row, and keep one user's chart
 * out of another's reach. Run with the compose stack up: see the harness header.
 */

let h: Harness;

beforeAll(async () => {
  // a token count stand-in: the real meter boots the CLI on the first agent created, over a second
  h = await startHarness({ measureTokens: async (texts) => texts.map((text) => text.length) });
  await seedWorlds();
});

afterAll(async () => {
  await h.stop();
});

// Agents made in one insert, for a test that is not about the agent routes.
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

interface World {
  user: number;
  chief: number;
  lead: number;
  worker: number;
  peer: number;
  sub: number;
  fresh: number;
}

// One chart per test that edits lines, its six seats placed in beforeAll so a test starts at the
// call it proves. Each is a user of its own, so no test sees another's lines.
const WORLDS = 5;
const worlds: Array<World> = [];

const take = (): World => {
  const world = worlds.pop();
  if (world === undefined) throw new Error('the charts ran out: raise WORLDS');
  return world;
};

const seedWorlds = async (): Promise<void> => {
  for (let index = 0; index < WORLDS; index += 1) {
    const user = await h.newUser();
    const agents = await newAgents(user, ['Chief', 'Lead', 'Worker', 'Peer', 'Sub', 'Fresh']);
    const seats: Array<number> = [];
    for (const agentId of agents) {
      seats.push((await h.api(user, 'POST', '/api/v1/org/seats', { agentId })).json.id as number);
    }
    const [chief = 0, lead = 0, worker = 0, peer = 0, sub = 0, fresh = 0] = seats;
    worlds.push({ user, chief, lead, worker, peer, sub, fresh });
  }
};

const nameOf = async (user: number): Promise<string> => {
  const { default: User } = await import('../database/models/User');
  return (await User.findByPk(user, { attributes: ['name'] }))?.name ?? '';
};

describe('the org chart over REST', () => {
  const line = (
    user: number,
    fromSeatId: number,
    toSeatId: number,
    extra: Record<string, unknown> = {},
  ) =>
    h.api(user, 'POST', '/api/v1/org/lines', { fromSeatId, toSeatId, kind: 'delegate', ...extra });

  // The chain Chief, Lead, Worker. The lower line is drawn first: a seat with a leader cannot take
  // on a seat with none. The lower line carries a back brief and no closing checklist.
  const chain = async (
    world: World,
  ): Promise<{
    down: Awaited<ReturnType<typeof line>>;
    drawn: Awaited<ReturnType<typeof line>>;
  }> => {
    const down = await line(world.user, world.lead, world.worker, {
      backBrief: true,
      closingChecklist: false,
    });
    return { down, drawn: await line(world.user, world.chief, world.lead) };
  };

  // Medium tier. Bug caught: a seat write that does not answer with the full row (the client swaps
  // it in with no refetch), a second seat for a placed agent let in or refused without the reason,
  // or a PATCH that clears the fields it did not name.
  test('places seats, refuses a second seat for an agent, and edits one field', async () => {
    const user = await h.newUser();
    const [chief, worker] = await newAgents(user, ['Chief', 'Worker']);
    const [placed, workerPlaced] = await Promise.all([
      h.api(user, 'POST', '/api/v1/org/seats', { agentId: chief, x: 10, y: 20 }),
      h.api(user, 'POST', '/api/v1/org/seats', { agentId: worker, maxRunning: 2 }),
    ]);
    expect(placed.status).toBe(201);
    expect(placed.json).toMatchObject({ agentId: chief, maxRunning: null, x: 10, y: 20 });
    const [again, moved] = await Promise.all([
      h.api(user, 'POST', '/api/v1/org/seats', { agentId: chief }),
      h.api(user, 'PATCH', `/api/v1/org/seats/${workerPlaced.json.id}`, { x: 5 }),
    ]);
    expect([again.status, again.json.error]).toEqual([
      409,
      'That agent already has a seat in the chart',
    ]);
    expect(moved.json).toMatchObject({
      id: workerPlaced.json.id,
      maxRunning: 2,
      x: 5,
      y: null,
    });
  });

  // Medium tier. Bug caught: an owner line draw that does not answer with the full row, a second
  // owner line to one seat let in or refused without the reason, an owner line refused on a seat that
  // also has a delegate line in, a chart read missing the owner lines or the owner's name, or an
  // owner line that cannot be removed.
  test('draws one owner line to a seat, refuses a second, reads it and removes it', async () => {
    const world = take();
    const { user } = world;
    // the lead has a delegate line in from the chief and may report to the owner as well, once
    await line(user, world.chief, world.lead);
    const reports = await h.api(user, 'POST', '/api/v1/org/owner-lines', { seatId: world.lead });
    expect(reports.status).toBe(201);
    expect(Object.keys(reports.json).toSorted()).toEqual([
      'createdAt',
      'id',
      'seatId',
      'updatedAt',
    ]);
    expect(reports.json.seatId).toBe(world.lead);
    const twice = await h.api(user, 'POST', '/api/v1/org/owner-lines', { seatId: world.lead });
    expect([twice.status, twice.json.error]).toEqual([409, 'That seat already reports to you.']);
    const withOwner = (await h.api(user, 'GET', '/api/v1/org')).json;
    expect(withOwner.ownerLines).toEqual([reports.json]);
    expect(withOwner.ownerName).toBe(await nameOf(user));
    const removed = await h.api(user, 'DELETE', `/api/v1/org/owner-lines/${reports.json.id}`);
    expect(removed.status).toBe(204);
    expect((await h.api(user, 'GET', '/api/v1/org')).json.ownerLines).toEqual([]);
  });

  // Medium tier. Bug caught: a line draw that does not answer with the full row, a closing checklist
  // switch not defaulting to on, a loop let through or refused without the reason, a consult line up
  // the chain refused, or a second delegate line onto a seat refused or replacing the first (its
  // line deleted or its settings lost).
  test('draws delegate and consult lines, refuses a loop with the reason, keeps a first leader', async () => {
    const world = take();
    const { user } = world;
    const { down, drawn } = await chain(world);
    expect(drawn.status).toBe(201);
    expect(drawn.json).toMatchObject({
      fromSeatId: world.chief,
      toSeatId: world.lead,
      kind: 'delegate',
      backBrief: false,
      closingChecklist: true,
    });
    const [loop, consultUp] = await Promise.all([
      line(user, world.worker, world.chief),
      line(user, world.worker, world.chief, { kind: 'consult' }),
    ]);
    expect([loop.status, loop.json.error]).toEqual([
      409,
      'Chief already delegates down to Worker, through Lead. A line back would make a loop.',
    ]);
    expect(consultUp.status).toBe(201);
    // the chief becomes the worker's second leader: the lead's line stays, settings and all
    const second = await line(user, world.chief, world.worker);
    expect(second.status).toBe(201);
    const leaders = (await h.api(user, 'GET', '/api/v1/org')).json.lines.filter(
      (row: { kind: string; toSeatId: number }) =>
        row.kind === 'delegate' && row.toSeatId === world.worker,
    );
    expect(leaders).toMatchObject([
      { id: down.json.id, fromSeatId: world.lead, backBrief: true, closingChecklist: false },
      { id: second.json.id, fromSeatId: world.chief, backBrief: false, closingChecklist: true },
    ]);
  });

  // Medium tier. Bug caught: a seat on its own refused under the lead, a line up the levels let
  // through or refused without the reason, or, with two leaders on the worker, a line back to either
  // let through.
  test('refuses a line up the levels with the reason and lets a seat on its own go under a lead', async () => {
    const world = take();
    const { user } = world;
    await chain(world);
    await line(user, world.chief, world.worker);
    // a seat on its own can go under the lead (a new seat is placed with no lines); a seat that
    // heads a tree of its own sits at level 1, above the lead at level 2, and is refused
    expect((await line(user, world.peer, world.sub)).status).toBe(201);
    expect((await line(user, world.lead, world.fresh)).status).toBe(201);
    const [level, upward] = await Promise.all([
      line(user, world.lead, world.peer),
      line(user, world.worker, world.chief),
    ]);
    expect([level.status, level.json.error]).toEqual([
      409,
      'Peer sits at level 1, the same as or higher than Lead at level 2. A seat can lead only seats below its own level.',
    ]);
    expect([upward.status, upward.json.error]).toEqual([
      409,
      'Chief already delegates to Worker. A line back would point up the chain.',
    ]);
  });

  // Medium tier. Bug caught: a PATCH that clears the fields it did not name, a switch flipped on a
  // line under a led seat refused by the level rule (judged against its own old line), a back brief
  // let on for a consult line or refused without the reason, or a line turned round judged against
  // its own old self.
  test('edits a line: a switch, the refusal with its reason, and turning it round', async () => {
    const world = take();
    const { user } = world;
    const { down, drawn } = await chain(world);
    const consultUp = await line(user, world.worker, world.chief, { kind: 'consult' });
    // a switch flipped on the line under the lead, whose source has a leader: the ends stay, so no
    // rule is read (judged without itself, the worker would count as a seat with no leader)
    const [briefOnConsult, checklistOn] = await Promise.all([
      h.api(user, 'PATCH', `/api/v1/org/lines/${consultUp.json.id}`, { backBrief: true }),
      h.api(user, 'PATCH', `/api/v1/org/lines/${down.json.id}`, { closingChecklist: true }),
    ]);
    expect([briefOnConsult.status, briefOnConsult.json.issues[0].message]).toEqual([
      400,
      'A back brief can only be switched on for a delegate line',
    ]);
    expect(checklistOn.json).toMatchObject({
      id: down.json.id,
      fromSeatId: world.lead,
      toSeatId: world.worker,
      backBrief: true,
      closingChecklist: true,
    });
    // the chief's line to the lead turned round: judged without its old self, both are level 1
    const turned = await h.api(user, 'PATCH', `/api/v1/org/lines/${drawn.json.id}`, {
      fromSeatId: world.lead,
      toSeatId: world.chief,
    });
    expect(turned.json).toMatchObject({
      id: drawn.json.id,
      fromSeatId: world.lead,
      toSeatId: world.chief,
    });
  });

  // Medium tier. Bug caught: a deleted seat's lines left in the chart, or another seat's lines
  // taken with it.
  test('removes a seat and the lines on it, and no others', async () => {
    const world = take();
    const { user } = world;
    const { down } = await chain(world);
    await line(user, world.worker, world.chief, { kind: 'consult' });
    await line(user, world.chief, world.worker);
    await line(user, world.peer, world.sub);
    await line(user, world.lead, world.fresh);
    expect((await h.api(user, 'DELETE', `/api/v1/org/seats/${world.chief}`)).status).toBe(200);
    const chart = await h.api(user, 'GET', '/api/v1/org');
    expect(chart.json.seats.map((seat: { id: number }) => seat.id).toSorted()).toEqual(
      [world.lead, world.worker, world.peer, world.sub, world.fresh].toSorted(),
    );
    expect(chart.json.lines).toMatchObject([
      { id: down.json.id, kind: 'delegate' },
      { fromSeatId: world.peer, toSeatId: world.sub },
      { fromSeatId: world.lead, toSeatId: world.fresh },
    ]);
  });

  // High tier (authorization: a loop would let each agent dispatch the other). Bug caught: two
  // opposite delegate lines drawn at once both passing the loop check, each against a chart that
  // did not have the other yet; the database alone cannot see a loop across two rows.
  test('lets only one of two opposite delegate lines drawn at once in', async () => {
    const user = await h.newUser();
    const agents = await newAgents(user, ['A', 'B']);
    const [a, b] = await Promise.all(
      agents.map(
        async (agentId) =>
          (await h.api(user, 'POST', '/api/v1/org/seats', { agentId })).json.id as number,
      ),
    );
    for (let round = 0; round < 5; round += 1) {
      const answers = await Promise.all(
        [
          [a, b],
          [b, a],
        ].map(async ([fromSeatId, toSeatId]) =>
          h.api(user, 'POST', '/api/v1/org/lines', { fromSeatId, toSeatId, kind: 'delegate' }),
        ),
      );
      expect(answers.map((answer) => answer.status).toSorted()).toEqual([201, 409]);
      const won = answers.find((answer) => answer.status === 201)?.json.id as number;
      expect((await h.api(user, 'DELETE', `/api/v1/org/lines/${won}`)).status).toBe(204);
    }
  });

  // High tier (authorization), one negative per resource. Bug caught: a user reading, changing or
  // deleting another user's seat, line or owner line, placing another user's agent, drawing a line
  // between another user's seats or an owner line to one, or reading another user's name; or a refusal that tells someone else's row apart from a missing one.
  test("keeps one user's chart out of another's reach", async () => {
    const owner = await h.newUser();
    const stranger = await h.newUser();
    const [mine, alsoMine] = await newAgents(owner, ['Mine', 'Also']);
    const seatA = (await h.api(owner, 'POST', '/api/v1/org/seats', { agentId: mine })).json
      .id as number;
    const seatB = (await h.api(owner, 'POST', '/api/v1/org/seats', { agentId: alsoMine })).json
      .id as number;
    const lineId = (
      await h.api(owner, 'POST', '/api/v1/org/lines', {
        fromSeatId: seatA,
        toSeatId: seatB,
        kind: 'delegate',
      })
    ).json.id as number;

    const ownerLineId = (await h.api(owner, 'POST', '/api/v1/org/owner-lines', { seatId: seatA }))
      .json.id as number;

    expect((await h.api(stranger, 'GET', '/api/v1/org')).json).toEqual({
      seats: [],
      lines: [],
      ownerLines: [],
      groups: [],
      ownerName: await nameOf(stranger),
    });
    const attempts: Array<[string, string, unknown, string]> = [
      ['POST', '/api/v1/org/seats', { agentId: mine }, 'No such agent'],
      ['PATCH', `/api/v1/org/seats/${seatA}`, { x: 1 }, 'No such seat'],
      ['PATCH', '/api/v1/org/seats/999999999', { x: 1 }, 'No such seat'],
      ['DELETE', `/api/v1/org/seats/${seatA}`, undefined, 'No such seat'],
      [
        'POST',
        '/api/v1/org/lines',
        { fromSeatId: seatB, toSeatId: seatA, kind: 'consult' },
        'No such seat',
      ],
      // a second leader onto a seat that has one, were the seats his
      [
        'POST',
        '/api/v1/org/lines',
        { fromSeatId: seatA, toSeatId: seatB, kind: 'delegate' },
        'No such seat',
      ],
      ['PATCH', `/api/v1/org/lines/${lineId}`, { backBrief: true }, 'No such line'],
      ['DELETE', `/api/v1/org/lines/${lineId}`, undefined, 'No such line'],
      ['POST', '/api/v1/org/owner-lines', { seatId: seatB }, 'No such seat'],
      ['POST', '/api/v1/org/owner-lines', { seatId: 999999999 }, 'No such seat'],
      ['DELETE', `/api/v1/org/owner-lines/${ownerLineId}`, undefined, 'No such owner line'],
    ];
    for (const [method, path, body, error] of attempts) {
      const answer = await h.api(stranger, method, path, body);
      expect([method, path, answer.status, answer.json.error]).toEqual([method, path, 404, error]);
    }
    const chart = (await h.api(owner, 'GET', '/api/v1/org')).json;
    expect(chart.seats.map((seat: { x: number | null }) => seat.x)).toEqual([null, null]);
    expect(chart.lines).toMatchObject([{ id: lineId, backBrief: false }]);
    expect(chart.ownerLines).toMatchObject([{ id: ownerLineId, seatId: seatA }]);
  });
});

describe('an approved org change that changes a line kind', () => {
  // Medium tier. Bug: an approved changeLineKind from a delegate line with its back brief on, to
  // any kind but consult, left the back brief on, so the line's own check refused it (a back brief
  // is a delegate line's alone) and the whole approval rolled back.
  test('a delegate line with a back brief becomes an observe line with the back brief off', async () => {
    const user = await h.newUser();
    const agents = await newAgents(user, ['Chief', 'Worker']);
    const [chief = 0, worker = 0] = agents;
    const seats = await Promise.all(
      agents.map(
        async (agentId) =>
          (await h.api(user, 'POST', '/api/v1/org/seats', { agentId })).json.id as number,
      ),
    );
    const [chiefSeat = 0, workerSeat = 0] = seats;
    await h.api(user, 'POST', '/api/v1/org/lines', {
      fromSeatId: chiefSeat,
      toSeatId: workerSeat,
      kind: 'delegate',
      backBrief: true,
    });

    const { sequelize } = await import('../database/models');
    const { writeChartEdits } = await import('../modules/org/org');
    await sequelize.transaction((transaction) =>
      writeChartEdits(
        user,
        [{ op: 'changeLineKind', from: chief, to: worker, kind: 'delegate', newKind: 'observe' }],
        transaction,
      ),
    );

    const chart = (await h.api(user, 'GET', '/api/v1/org')).json;
    expect(chart.lines).toMatchObject([{ kind: 'observe', backBrief: false }]);
  });
});

describe('verifier lists and deleted agents', () => {
  // Medium tier. Bug: an agent's delete left its id on the org's list and a plan's own list, so the
  // client's save of the list it was given (PUT /org/verifiers, PATCH /plans/:id) was refused.
  test("an agent's delete takes it off both lists, and both save back unchanged", async () => {
    const user = await h.newUser();
    const [gone = 0, kept = 0] = await newAgents(user, ['Gone', 'Kept']);
    expect(
      (await h.api(user, 'PUT', '/api/v1/org/verifiers', { verifierAgentIds: [gone, kept] }))
        .status,
    ).toBe(200);
    const created = await h.api(user, 'POST', '/api/v1/plans', {
      title: 'Lists',
      projectId: await h.newProject(user, 'lists'),
      verifierAgentIds: [gone, kept],
    });
    expect(created.status).toBe(200);
    const planId = created.json.id as number;

    expect((await h.api(user, 'DELETE', `/api/v1/agents/${gone}`)).status).toBe(204);

    // stored without it, not only read without it
    const { default: OrgSettings } = await import('../database/models/OrgSettings');
    const { default: BoardPlan } = await import('../database/models/BoardPlan');
    expect((await OrgSettings.findByPk(user))?.verifierAgentIds).toEqual([kept]);
    expect((await BoardPlan.findByPk(planId))?.verifierAgentIds).toEqual([kept]);

    const org = (await h.api(user, 'GET', '/api/v1/org/verifiers')).json;
    expect(org.verifierAgentIds).toEqual([kept]);
    const page = (await h.api(user, 'GET', `/api/v1/plans/${planId}`)).json;
    expect([page.verifierAgentIds, page.version]).toEqual([[kept], created.json.version + 1]);

    const putBack = await h.api(user, 'PUT', '/api/v1/org/verifiers', {
      verifierAgentIds: org.verifierAgentIds,
    });
    const patchBack = await h.api(user, 'PATCH', `/api/v1/plans/${planId}`, {
      version: page.version,
      verifierAgentIds: page.verifierAgentIds,
    });
    expect([putBack.status, patchBack.status]).toEqual([200, 200]);
  });

  // Medium tier, cross-user. Bug: a list stored before the delete fix, holding an id that is not the
  // owner's agent (here another user's), is answered as it is stored, or filtered by whether the
  // agent exists rather than whose it is, so the id reaches the client and its save is refused.
  test("a stored list answers only the owner's agents", async () => {
    const [owner, stranger] = [await h.newUser(), await h.newUser()];
    const [mine = 0] = await newAgents(owner, ['Mine']);
    const [theirs = 0] = await newAgents(stranger, ['Theirs']);
    const { default: OrgSettings } = await import('../database/models/OrgSettings');
    await OrgSettings.upsert({ userId: owner, verifierAgentIds: [theirs, mine] });
    const created = await h.api(owner, 'POST', '/api/v1/plans', {
      title: 'Stale',
      projectId: await h.newProject(owner, 'stale'),
    });
    const { default: BoardPlan } = await import('../database/models/BoardPlan');
    await BoardPlan.update(
      { verifierAgentIds: [mine, theirs] },
      { where: { id: created.json.id as number } },
    );

    const org = (await h.api(owner, 'GET', '/api/v1/org/verifiers')).json;
    const page = (await h.api(owner, 'GET', `/api/v1/plans/${created.json.id}`)).json;
    expect([org.verifierAgentIds, page.verifierAgentIds]).toEqual([[mine], [mine]]);
    const putBack = await h.api(owner, 'PUT', '/api/v1/org/verifiers', {
      verifierAgentIds: org.verifierAgentIds,
    });
    expect(putBack.status).toBe(200);
    // another user's agent is still refused on a save
    const refused = await h.api(owner, 'PUT', '/api/v1/org/verifiers', {
      verifierAgentIds: [theirs],
    });
    expect(refused.status).toBe(404);
  });
});
