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
  h = await startHarness();
}, 120_000);

afterAll(async () => {
  await h.stop();
}, 60_000);

const agentBody = (name: string) => ({
  name,
  definition: `You are ${name}.`,
  defaultModel: 'haiku',
  defaultEffort: 'low',
});

const newAgent = async (user: number, name: string): Promise<number> => {
  const created = await h.api(user, 'POST', '/api/v1/agents', agentBody(name));
  expect(created.status).toBe(201);
  return created.json.id as number;
};

describe('the org chart over REST', () => {
  // Medium tier (the chart's endpoints). Bug caught: a write that does not answer with the full
  // row (the client swaps it in with no refetch), a chart rule the routes do not apply or apply to
  // a line's own old self on a PATCH, a refusal without the reason the editor shows, a PATCH that
  // clears the fields it did not name, or a deleted seat's lines left in the chart.
  test('places seats, draws and redraws lines, refuses with the reason, and removes', async () => {
    const user = await h.newUser();
    const [chief, lead, worker] = [
      await newAgent(user, 'Chief'),
      await newAgent(user, 'Lead'),
      await newAgent(user, 'Worker'),
    ];
    const placed = await h.api(user, 'POST', '/api/v1/org/seats', { agentId: chief, x: 10, y: 20 });
    expect(placed.status).toBe(201);
    expect(placed.json).toMatchObject({ agentId: chief, maxRunning: null, x: 10, y: 20 });
    const chiefSeat = placed.json.id as number;
    const leadSeat = (await h.api(user, 'POST', '/api/v1/org/seats', { agentId: lead })).json
      .id as number;
    const workerSeat = (
      await h.api(user, 'POST', '/api/v1/org/seats', { agentId: worker, maxRunning: 2 })
    ).json.id as number;
    const again = await h.api(user, 'POST', '/api/v1/org/seats', { agentId: chief });
    expect([again.status, again.json.error]).toEqual([
      409,
      'That agent already has a seat in the chart',
    ]);

    const moved = await h.api(user, 'PATCH', `/api/v1/org/seats/${workerSeat}`, { x: 5 });
    expect(moved.json).toMatchObject({ id: workerSeat, maxRunning: 2, x: 5, y: null });
    const uncapped = await h.api(user, 'PATCH', `/api/v1/org/seats/${workerSeat}`, {
      maxRunning: null,
    });
    expect(uncapped.json).toMatchObject({ maxRunning: null, x: 5 });
    const swapped = await h.api(user, 'PATCH', `/api/v1/org/seats/${workerSeat}`, {
      agentId: lead,
    });
    expect(swapped.status).toBe(400);

    const drawn = await h.api(user, 'POST', '/api/v1/org/lines', {
      fromSeatId: chiefSeat,
      toSeatId: leadSeat,
      kind: 'delegate',
    });
    expect(drawn.status).toBe(201);
    expect(drawn.json).toMatchObject({
      fromSeatId: chiefSeat,
      toSeatId: leadSeat,
      kind: 'delegate',
      backBrief: false,
    });
    const down = (
      await h.api(user, 'POST', '/api/v1/org/lines', {
        fromSeatId: leadSeat,
        toSeatId: workerSeat,
        kind: 'delegate',
        backBrief: true,
      })
    ).json.id as number;
    const loop = await h.api(user, 'POST', '/api/v1/org/lines', {
      fromSeatId: workerSeat,
      toSeatId: chiefSeat,
      kind: 'delegate',
    });
    expect([loop.status, loop.json.error]).toEqual([
      409,
      'This delegate line would make a loop: Chief is above Worker (Chief → Lead → Worker).',
    ]);
    const consultUp = await h.api(user, 'POST', '/api/v1/org/lines', {
      fromSeatId: workerSeat,
      toSeatId: chiefSeat,
      kind: 'consult',
    });
    expect(consultUp.status).toBe(201);
    const briefOnConsult = await h.api(user, 'PATCH', `/api/v1/org/lines/${consultUp.json.id}`, {
      backBrief: true,
    });
    expect([briefOnConsult.status, briefOnConsult.json.issues[0].message]).toEqual([
      400,
      'A back brief can only be switched on for a delegate line',
    ]);

    // the line under the lead moved to hang off the chief: its old self is not a second parent
    const rehung = await h.api(user, 'PATCH', `/api/v1/org/lines/${down}`, {
      fromSeatId: chiefSeat,
    });
    expect(rehung.json).toMatchObject({
      id: down,
      fromSeatId: chiefSeat,
      toSeatId: workerSeat,
      backBrief: true,
    });

    expect((await h.api(user, 'DELETE', `/api/v1/org/seats/${chiefSeat}`)).status).toBe(204);
    const chart = await h.api(user, 'GET', '/api/v1/org');
    expect(chart.json.seats.map((seat: { id: number }) => seat.id)).toEqual([leadSeat, workerSeat]);
    expect(chart.json.lines).toEqual([]);
  }, 10_000); // about 40 sequential requests, one second on a quiet machine: a liveness bound, not a speed claim

  // High tier (authorization: a loop would let each agent dispatch the other). Bug caught: two
  // opposite delegate lines drawn at once both passing the loop check, each against a chart that
  // did not have the other yet; the database alone cannot see a loop across two rows.
  test('lets only one of two opposite delegate lines drawn at once in', async () => {
    const user = await h.newUser();
    const [a, b] = [
      (await h.api(user, 'POST', '/api/v1/org/seats', { agentId: await newAgent(user, 'A') })).json
        .id as number,
      (await h.api(user, 'POST', '/api/v1/org/seats', { agentId: await newAgent(user, 'B') })).json
        .id as number,
    ];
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
  // deleting another user's seat or line, placing another user's agent, or drawing a line between
  // another user's seats; or a refusal that tells someone else's row apart from a missing one.
  test("keeps one user's chart out of another's reach", async () => {
    const owner = await h.newUser();
    const stranger = await h.newUser();
    const [mine, alsoMine] = [await newAgent(owner, 'Mine'), await newAgent(owner, 'Also')];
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

    expect((await h.api(stranger, 'GET', '/api/v1/org')).json).toEqual({ seats: [], lines: [] });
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
      ['PATCH', `/api/v1/org/lines/${lineId}`, { backBrief: true }, 'No such line'],
      ['DELETE', `/api/v1/org/lines/${lineId}`, undefined, 'No such line'],
    ];
    for (const [method, path, body, error] of attempts) {
      const answer = await h.api(stranger, method, path, body);
      expect([method, path, answer.status, answer.json.error]).toEqual([method, path, 404, error]);
    }
    const chart = (await h.api(owner, 'GET', '/api/v1/org')).json;
    expect(chart.seats.map((seat: { x: number | null }) => seat.x)).toEqual([null, null]);
    expect(chart.lines).toMatchObject([{ id: lineId, backBrief: false }]);
  });
});
