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
  // saved or not returned, a delegate line onto a seat that has a delegator refused, or not replacing
  // it (the old line left beside it, or its settings carried over), on a POST or a PATCH, or a
  // loop or upward line let through because its target has a delegator, or a deleted seat's lines
  // left in the chart. Owner lines: a draw that does not answer with the full row, a second owner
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
    // two lines of the chain Chief, Lead, Worker
    const [again, moved, drawn, down] = await Promise.all([
      h.api(user, 'POST', '/api/v1/org/seats', { agentId: chief }),
      h.api(user, 'PATCH', `/api/v1/org/seats/${workerSeat}`, { x: 5 }),
      h.api(user, 'POST', '/api/v1/org/lines', {
        fromSeatId: chiefSeat,
        toSeatId: leadSeat,
        kind: 'delegate',
      }),
      h.api(user, 'POST', '/api/v1/org/lines', {
        fromSeatId: leadSeat,
        toSeatId: workerSeat,
        kind: 'delegate',
        backBrief: true,
        closingChecklist: false,
      }),
    ]);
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
      'This delegate line would make a loop: Chief is above Worker (Chief → Lead → Worker).',
    ]);
    expect(consultUp.status).toBe(201);

    // the line under the lead moved to hang off the chief: its old self is not a second parent
    const [briefOnConsult, rehung] = await Promise.all([
      h.api(user, 'PATCH', `/api/v1/org/lines/${consultUp.json.id}`, { backBrief: true }),
      h.api(user, 'PATCH', `/api/v1/org/lines/${downId}`, { fromSeatId: chiefSeat }),
    ]);
    expect([briefOnConsult.status, briefOnConsult.json.issues[0].message]).toEqual([
      400,
      'A back brief can only be switched on for a delegate line',
    ]);
    expect(rehung.json).toMatchObject({
      id: downId,
      fromSeatId: chiefSeat,
      toSeatId: workerSeat,
      backBrief: true,
      closingChecklist: false,
    });
    const checklistOn = await h.api(user, 'PATCH', `/api/v1/org/lines/${downId}`, {
      closingChecklist: true,
    });
    expect(checklistOn.json).toMatchObject({
      id: downId,
      fromSeatId: chiefSeat,
      backBrief: true,
      closingChecklist: true,
    });

    // the lead takes the worker from the chief: the chief's line (back brief on) is replaced, and
    // the new one starts from the defaults
    const replaced = await h.api(user, 'POST', '/api/v1/org/lines', {
      fromSeatId: leadSeat,
      toSeatId: workerSeat,
      kind: 'delegate',
    });
    expect(replaced.status).toBe(201);
    expect(replaced.json).toMatchObject({
      fromSeatId: leadSeat,
      toSeatId: workerSeat,
      backBrief: false,
      closingChecklist: true,
    });
    expect(replaced.json.id).not.toBe(downId);
    const afterReplace = (await h.api(user, 'GET', '/api/v1/org')).json.lines as Array<{
      id: number;
      fromSeatId: number;
      toSeatId: number;
      kind: string;
    }>;
    expect(
      afterReplace
        .filter((line) => line.kind === 'delegate' && line.toSeatId === workerSeat)
        .map((line) => [line.id, line.fromSeatId]),
    ).toEqual([[replaced.json.id, leadSeat]]);
    expect(afterReplace.some((line) => line.id === downId)).toBe(false);
    // the loop rules still hold with a delegator on the target: the worker is under the lead,
    // which has the chief above it
    const [upward, stillLoop] = await Promise.all([
      h.api(user, 'POST', '/api/v1/org/lines', {
        fromSeatId: workerSeat,
        toSeatId: leadSeat,
        kind: 'delegate',
      }),
      h.api(user, 'POST', '/api/v1/org/lines', {
        fromSeatId: workerSeat,
        toSeatId: chiefSeat,
        kind: 'delegate',
      }),
    ]);
    expect([upward.status, upward.json.error]).toEqual([
      409,
      'A delegate line runs down only: Lead already delegates to Worker, so Worker cannot delegate to it.',
    ]);
    expect([stillLoop.status, stillLoop.json.error]).toEqual([
      409,
      'This delegate line would make a loop: Chief is above Worker (Chief → Lead → Worker).',
    ]);
    // a PATCH that points a line onto a seat with a delegator replaces that one the same way: the
    // lead's line to the worker turned round to run worker to lead drops the chief's line to the lead
    const turned = await h.api(user, 'PATCH', `/api/v1/org/lines/${replaced.json.id}`, {
      fromSeatId: workerSeat,
      toSeatId: leadSeat,
    });
    expect(turned.json).toMatchObject({
      id: replaced.json.id,
      fromSeatId: workerSeat,
      toSeatId: leadSeat,
    });
    const delegates = (await h.api(user, 'GET', '/api/v1/org')).json.lines.filter(
      (line: { kind: string }) => line.kind === 'delegate',
    );
    expect(delegates.map((line: { id: number }) => line.id)).toEqual([replaced.json.id]);

    expect((await h.api(user, 'DELETE', `/api/v1/org/seats/${chiefSeat}`)).status).toBe(204);
    const chart = await h.api(user, 'GET', '/api/v1/org');
    expect(chart.json.seats.map((seat: { id: number }) => seat.id).toSorted()).toEqual(
      [leadSeat, workerSeat].toSorted(),
    );
    expect(chart.json.lines).toMatchObject([{ id: replaced.json.id, kind: 'delegate' }]);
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
      // a delegate line onto a seat that has a delegator would replace it, were the seats his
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
