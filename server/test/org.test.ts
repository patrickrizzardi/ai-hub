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
}, 120_000);

afterAll(async () => {
  await h.stop();
}, 60_000);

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

const nameOf = async (user: number): Promise<string> => {
  const { default: User } = await import('../database/models/User');
  return (await User.findByPk(user, { attributes: ['name'] }))?.name ?? '';
};

describe('the org chart over REST', () => {
  // Medium tier (the chart's endpoints). Bug caught: a write that does not answer with the full
  // row (the client swaps it in with no refetch), a chart rule the routes do not apply or apply to
  // a line's own old self on a PATCH, a refusal without the reason the editor shows, a PATCH that
  // clears the fields it did not name, a line's closing checklist switch not defaulting to on, not
  // saved or not returned, a second delegate line onto a seat refused or replacing the first (its
  // line deleted or its settings lost), a line up the levels let through or refused without the
  // reason, a PATCH judged against its own old line, a switch flipped on a line under a led seat
  // refused by the level rule, a loop or upward line let through, or a deleted seat's lines left in
  // the chart. Owner lines: a draw that does not answer with the full row, a second owner
  // line to one seat let in or refused without the reason, an owner line refused on a seat that
  // also has a delegate line in, a chart read missing the owner lines or the owner's name, or an
  // owner line that cannot be removed.
  test('places seats, draws and redraws lines, refuses with the reason, and removes', async () => {
    const user = await h.newUser();
    const [chief, lead, worker] = await newAgents(user, ['Chief', 'Lead', 'Worker']);
    const [placed, leadPlaced, workerPlaced] = await Promise.all([
      h.api(user, 'POST', '/api/v1/org/seats', { agentId: chief, x: 10, y: 20 }),
      h.api(user, 'POST', '/api/v1/org/seats', { agentId: lead }),
      h.api(user, 'POST', '/api/v1/org/seats', { agentId: worker, maxRunning: 2 }),
    ]);
    expect(placed.status).toBe(201);
    expect(placed.json).toMatchObject({ agentId: chief, maxRunning: null, x: 10, y: 20 });
    const chiefSeat = placed.json.id as number;
    const leadSeat = leadPlaced.json.id as number;
    const workerSeat = workerPlaced.json.id as number;

    // none of these depends on another: a second seat for a placed agent, a partial edit, and the
    // lower line of the chain Chief, Lead, Worker (drawn first: a seat with a leader cannot take
    // on a seat with none)
    const [again, moved, down] = await Promise.all([
      h.api(user, 'POST', '/api/v1/org/seats', { agentId: chief }),
      h.api(user, 'PATCH', `/api/v1/org/seats/${workerSeat}`, { x: 5 }),
      h.api(user, 'POST', '/api/v1/org/lines', {
        fromSeatId: leadSeat,
        toSeatId: workerSeat,
        kind: 'delegate',
        backBrief: true,
        closingChecklist: false,
      }),
    ]);
    const drawn = await h.api(user, 'POST', '/api/v1/org/lines', {
      fromSeatId: chiefSeat,
      toSeatId: leadSeat,
      kind: 'delegate',
    });
    expect([again.status, again.json.error]).toEqual([
      409,
      'That agent already has a seat in the chart',
    ]);
    expect(moved.json).toMatchObject({ id: workerSeat, maxRunning: 2, x: 5, y: null });
    expect(drawn.status).toBe(201);

    // the lead has a delegate line in from the chief and may report to the owner as well, once
    const reports = await h.api(user, 'POST', '/api/v1/org/owner-lines', { seatId: leadSeat });
    expect(reports.status).toBe(201);
    expect(Object.keys(reports.json).toSorted()).toEqual([
      'createdAt',
      'id',
      'seatId',
      'updatedAt',
    ]);
    expect(reports.json.seatId).toBe(leadSeat);
    const twice = await h.api(user, 'POST', '/api/v1/org/owner-lines', { seatId: leadSeat });
    expect([twice.status, twice.json.error]).toEqual([409, 'That seat already reports to you.']);
    const withOwner = (await h.api(user, 'GET', '/api/v1/org')).json;
    expect(withOwner.ownerLines).toEqual([reports.json]);
    expect(withOwner.ownerName).toBe(await nameOf(user));
    const removed = await h.api(user, 'DELETE', `/api/v1/org/owner-lines/${reports.json.id}`);
    expect(removed.status).toBe(204);
    expect((await h.api(user, 'GET', '/api/v1/org')).json.ownerLines).toEqual([]);

    expect(drawn.json).toMatchObject({
      fromSeatId: chiefSeat,
      toSeatId: leadSeat,
      kind: 'delegate',
      backBrief: false,
      closingChecklist: true,
    });
    const downId = down.json.id as number;

    const [loop, consultUp] = await Promise.all([
      h.api(user, 'POST', '/api/v1/org/lines', {
        fromSeatId: workerSeat,
        toSeatId: chiefSeat,
        kind: 'delegate',
      }),
      h.api(user, 'POST', '/api/v1/org/lines', {
        fromSeatId: workerSeat,
        toSeatId: chiefSeat,
        kind: 'consult',
      }),
    ]);
    expect([loop.status, loop.json.error]).toEqual([
      409,
      'Chief already delegates down to Worker, through Lead. A line back would make a loop.',
    ]);
    expect(consultUp.status).toBe(201);

    // a switch flipped on the line under the lead, whose source has a leader: the ends stay, so no
    // rule is read (judged without itself, the worker would count as a seat with no leader)
    const [briefOnConsult, checklistOn] = await Promise.all([
      h.api(user, 'PATCH', `/api/v1/org/lines/${consultUp.json.id}`, { backBrief: true }),
      h.api(user, 'PATCH', `/api/v1/org/lines/${downId}`, { closingChecklist: true }),
    ]);
    expect([briefOnConsult.status, briefOnConsult.json.issues[0].message]).toEqual([
      400,
      'A back brief can only be switched on for a delegate line',
    ]);
    expect(checklistOn.json).toMatchObject({
      id: downId,
      fromSeatId: leadSeat,
      toSeatId: workerSeat,
      backBrief: true,
      closingChecklist: true,
    });

    // the chief becomes the worker's second leader: the lead's line stays, settings and all
    const second = await h.api(user, 'POST', '/api/v1/org/lines', {
      fromSeatId: chiefSeat,
      toSeatId: workerSeat,
      kind: 'delegate',
    });
    expect(second.status).toBe(201);
    const leaders = (await h.api(user, 'GET', '/api/v1/org')).json.lines.filter(
      (line: { kind: string; toSeatId: number }) =>
        line.kind === 'delegate' && line.toSeatId === workerSeat,
    );
    expect(leaders).toMatchObject([
      { id: downId, fromSeatId: leadSeat, backBrief: true, closingChecklist: true },
      { id: second.json.id, fromSeatId: chiefSeat, backBrief: false, closingChecklist: true },
    ]);

    // a seat on its own can go under the lead (a new seat is placed with no lines); a seat that
    // heads a tree of its own sits at level 1, above the lead at level 2, and is refused; and with
    // two leaders on the worker, a line back to either is still refused
    const [peer, sub, fresh] = await newAgents(user, ['Peer', 'Sub', 'Fresh']);
    const seatOf = async (agentId: number | undefined): Promise<number> =>
      (await h.api(user, 'POST', '/api/v1/org/seats', { agentId })).json.id as number;
    const [peerSeat, subSeat, freshSeat] = [
      await seatOf(peer),
      await seatOf(sub),
      await seatOf(fresh),
    ];
    expect(
      (
        await h.api(user, 'POST', '/api/v1/org/lines', {
          fromSeatId: peerSeat,
          toSeatId: subSeat,
          kind: 'delegate',
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await h.api(user, 'POST', '/api/v1/org/lines', {
          fromSeatId: leadSeat,
          toSeatId: freshSeat,
          kind: 'delegate',
        })
      ).status,
    ).toBe(201);
    const [level, upward] = await Promise.all([
      h.api(user, 'POST', '/api/v1/org/lines', {
        fromSeatId: leadSeat,
        toSeatId: peerSeat,
        kind: 'delegate',
      }),
      h.api(user, 'POST', '/api/v1/org/lines', {
        fromSeatId: workerSeat,
        toSeatId: chiefSeat,
        kind: 'delegate',
      }),
    ]);
    expect([level.status, level.json.error]).toEqual([
      409,
      'Peer sits at level 1, the same as or higher than Lead at level 2. A seat can lead only seats below its own level.',
    ]);
    expect([upward.status, upward.json.error]).toEqual([
      409,
      'Chief already delegates to Worker. A line back would point up the chain.',
    ]);

    // the chief's line to the lead turned round: judged without its old self, both are level 1
    const turned = await h.api(user, 'PATCH', `/api/v1/org/lines/${drawn.json.id}`, {
      fromSeatId: leadSeat,
      toSeatId: chiefSeat,
    });
    expect(turned.json).toMatchObject({
      id: drawn.json.id,
      fromSeatId: leadSeat,
      toSeatId: chiefSeat,
    });

    expect((await h.api(user, 'DELETE', `/api/v1/org/seats/${chiefSeat}`)).status).toBe(204);
    const chart = await h.api(user, 'GET', '/api/v1/org');
    expect(chart.json.seats.map((seat: { id: number }) => seat.id).toSorted()).toEqual(
      [leadSeat, workerSeat, peerSeat, subSeat, freshSeat].toSorted(),
    );
    expect(chart.json.lines).toMatchObject([
      { id: downId, kind: 'delegate' },
      { fromSeatId: peerSeat, toSeatId: subSeat },
      { fromSeatId: leadSeat, toSeatId: freshSeat },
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
