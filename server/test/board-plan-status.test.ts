import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { RowUpdatedMessage } from '../../shared/validation/RowUpdated';
import type { TaskStatus, TaskView } from '../../shared/validation/Board';
import type { FinishedPlan } from '../modules/board/planEvents';
import type { CardCounts, PlanState } from '../modules/board/planStatus';
import { nextPlanStatus } from '../modules/board/planStatus';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * A plan's status follows its cards (modules/board/planStatus.ts, called from write.ts setStatus and
 * tasks.ts). High tier for the decision (a state machine that decides what the owner's board says);
 * the first block tests the pure decision, one named row per rule, and the second the writes through
 * the move engine over the real migrations, so the plan moves in the card's transaction. Run with the
 * compose stack up: see harness.ts.
 */

const plan = (fields: Partial<PlanState> = {}): PlanState => ({
  status: 'queued',
  statusByHand: false,
  approval: null,
  ...fields,
});

const cards = (fields: Partial<CardCounts> = {}): CardCounts => ({
  total: 2,
  closed: 0,
  done: 0,
  started: 0,
  ...fields,
});

describe('nextPlanStatus', () => {
  // Bug caught: a plan that stays queued or backlog after work began, or an open plan jumping to
  // inProgress with no card started.
  test.each<[string, PlanState, CardCounts, TaskStatus | null]>([
    ['rule 1: queued, a card started', plan(), cards({ started: 1 }), 'inProgress'],
    [
      'rule 1: backlog, a card started',
      plan({ status: 'backlog' }),
      cards({ started: 1 }),
      'inProgress',
    ],
    ['rule 1: queued, no card started', plan(), cards(), null],
    ['rule 1: already inProgress', plan({ status: 'inProgress' }), cards({ started: 1 }), null],
    [
      'rule 1: a done card counts as started',
      plan(),
      cards({ closed: 1, done: 1, started: 1 }),
      'inProgress',
    ],
    ['rule 1: a cancelled card alone is not a start', plan(), cards({ closed: 1 }), null],
  ])('%s', (_name, state, counts, expected) => {
    expect(nextPlanStatus(state, counts, false)).toBe(expected);
  });

  // Bug caught: a plan with every card closed that stays open, finishes done with nothing done, or
  // finishes at all while one card is still open.
  test.each<[string, PlanState, CardCounts, TaskStatus | null]>([
    [
      'rule 2: all closed, one done',
      plan({ status: 'inProgress' }),
      cards({ closed: 2, done: 1, started: 1 }),
      'done',
    ],
    [
      'rule 2: all done',
      plan({ status: 'inProgress' }),
      cards({ closed: 2, done: 2, started: 2 }),
      'done',
    ],
    ['rule 2: all cancelled', plan({ status: 'inProgress' }), cards({ closed: 2 }), 'cancelled'],
    [
      'rule 2: a queued plan whose cards all closed',
      plan(),
      cards({ closed: 2, done: 2, started: 2 }),
      'done',
    ],
    [
      'rule 2: one card still open',
      plan({ status: 'inProgress' }),
      cards({ closed: 1, done: 1, started: 1 }),
      null,
    ],
  ])('%s', (_name, state, counts, expected) => {
    expect(nextPlanStatus(state, counts, false)).toBe(expected);
  });

  // Bug caught: a reopened or added card leaving a finished plan finished, or a derived finish not
  // following the cards when the mix of done and cancelled changes.
  test.each<[string, PlanState, CardCounts, boolean, TaskStatus | null]>([
    [
      'rule 3: done plan, card reopened',
      plan({ status: 'done' }),
      cards({ closed: 1, done: 1, started: 1 }),
      true,
      'inProgress',
    ],
    [
      'rule 3: cancelled plan the hub derived, card added',
      plan({ status: 'cancelled' }),
      cards({ closed: 1 }),
      false,
      'inProgress',
    ],
    [
      'rule 3: derived done plan whose done card was cancelled',
      plan({ status: 'done' }),
      cards({ closed: 2 }),
      false,
      'cancelled',
    ],
    [
      'rule 3: finished plan with every card closed stays',
      plan({ status: 'done' }),
      cards({ closed: 2, done: 1, started: 1 }),
      false,
      null,
    ],
  ])('%s', (_name, state, counts, reopened, expected) => {
    expect(nextPlanStatus(state, counts, reopened)).toBe(expected);
  });

  // Bug caught: a plan with nothing on it, or one the owner has not approved or has rejected,
  // changing on a card move.
  test.each<[string, PlanState, CardCounts, TaskStatus | null]>([
    ['rule 4: no cards', plan(), cards({ total: 0 }), null],
    ['rule 5: awaiting approval', plan({ approval: 'pending' }), cards({ started: 1 }), null],
    ['rule 5: rejected', plan({ approval: 'rejected' }), cards({ closed: 2 }), null],
    [
      'rule 5: approved moves like any plan',
      plan({ approval: 'approved' }),
      cards({ started: 1 }),
      'inProgress',
    ],
    [
      "a plan of another status is not the hub's to move",
      plan({ status: 'parked' }),
      cards({ started: 1 }),
      null,
    ],
  ])('%s', (_name, state, counts, expected) => {
    expect(nextPlanStatus(state, counts, false)).toBe(expected);
  });

  // Bug caught: a card move overriding the status the owner set by hand, or a reopen failing to
  // override it.
  test.each<[string, PlanState, CardCounts, boolean, TaskStatus | null]>([
    [
      'rule 6: hand-set queued, a card started',
      plan({ statusByHand: true }),
      cards({ started: 1 }),
      false,
      null,
    ],
    [
      'rule 6: hand-set inProgress, every card closed',
      plan({ status: 'inProgress', statusByHand: true }),
      cards({ closed: 2, done: 2, started: 2 }),
      false,
      null,
    ],
    [
      'rule 6: hand-set done, a card added',
      plan({ status: 'done', statusByHand: true }),
      cards({ closed: 1, done: 1, started: 1 }),
      false,
      null,
    ],
    [
      'rule 6: hand-set done, a card reopened',
      plan({ status: 'done', statusByHand: true }),
      cards({ closed: 1, done: 1, started: 1 }),
      true,
      'inProgress',
    ],
    [
      'rule 6: hand-set cancelled, a card reopened',
      plan({ status: 'cancelled', statusByHand: true }),
      cards({ closed: 1 }),
      true,
      'inProgress',
    ],
  ])('%s', (_name, state, counts, reopened, expected) => {
    expect(nextPlanStatus(state, counts, reopened)).toBe(expected);
  });
});

type Board = typeof import('../modules/board/moves') & typeof import('../modules/board/tasks');

let h: Harness;
let board: Board;
let user: number;
let project: number;
let published: Array<RowUpdatedMessage> = [];
let finished: Array<FinishedPlan> = [];
let planRow: (id: number) => Promise<{ status: string; version: number; statusByHand: boolean }>;
let newPlan: (fields?: { approval?: 'pending' | 'rejected' | 'approved' }) => Promise<number>;

const owner = { kind: 'owner' } as const;

beforeAll(async () => {
  h = await startHarness();
  board = {
    ...(await import('../modules/board/moves')),
    ...(await import('../modules/board/tasks')),
  };
  const { default: BoardPlan } = await import('../database/models/BoardPlan');
  user = await h.newUser();
  project = await h.newProject(user, 'alpha');
  newPlan = async (fields = {}) =>
    (
      await BoardPlan.create({
        userId: user,
        projectId: project,
        title: 'Plan',
        status: 'queued',
        ...fields,
      })
    ).id;
  planRow = async (id) => {
    const row = await BoardPlan.findOne({ where: { id, userId: user } });
    if (row === null) throw new Error(`plan ${id} is gone`);
    return { status: row.status, version: row.version, statusByHand: row.statusByHand };
  };
  const { setRowUpdatePublisher } = await import('../modules/library/rowUpdated');
  setRowUpdatePublisher((_user, message) => {
    if (message.type === 'rowUpdated') published.push(message);
  });
  const { onPlanFinished } = await import('../modules/board/plans');
  onPlanFinished((_user, finishedPlan) => finished.push(finishedPlan));
});

afterAll(async () => {
  await h.stop();
});

const card = async (planId: number): Promise<TaskView> =>
  board.createTask(user, owner, { title: 'card', planId, status: 'queued' });

const put = async (id: number, to: TaskStatus): Promise<TaskView> =>
  board.moveTask(user, owner, id, { to });

describe('a card move moves its plan in the same write', () => {
  // Bug caught: a plan that stays queued while its cards are being worked, or one that does not
  // tell the owner's open clients it moved.
  test('rule 1: the first card to start moves the plan to inProgress, and is published', async () => {
    const planId = await newPlan();
    const [first, second] = [await card(planId), await card(planId)];
    const before = await planRow(planId);
    published = [];
    await put(first.id, 'inProgress');
    expect(await planRow(planId)).toEqual({
      status: 'inProgress',
      version: before.version + 1,
      statusByHand: false,
    });
    expect(
      published.some(
        (m) => m.kind === 'boardPlan' && m.row.id === planId && m.row.status === 'inProgress',
      ),
    ).toBe(true);
    await put(second.id, 'inProgress');
    expect((await planRow(planId)).version).toBe(before.version + 1);
  });

  // Bug caught: a plan that stays open after its last card closed, a plan finished with an open card,
  // or its watchers never told.
  test('rule 2: the last card closing moves the plan to done and tells its watchers', async () => {
    const planId = await newPlan();
    const [first, second] = [await card(planId), await card(planId)];
    await put(first.id, 'inProgress');
    await put(first.id, 'done');
    expect((await planRow(planId)).status).toBe('inProgress');
    finished = [];
    await put(second.id, 'cancelled');
    expect((await planRow(planId)).status).toBe('done');
    expect(finished).toEqual([
      { id: planId, title: 'Plan', status: 'done', by: 'the hub, from its cards' },
    ]);
  });

  // Bug caught: a plan whose every card was cancelled ending done.
  test('rule 2: every card cancelled ends the plan cancelled', async () => {
    const planId = await newPlan();
    const [first, second] = [await card(planId), await card(planId)];
    await put(first.id, 'cancelled');
    await put(second.id, 'cancelled');
    expect((await planRow(planId)).status).toBe('cancelled');
  });

  // Bug caught: a reopened card leaving its plan done, or a card added to a finished plan leaving it
  // finished.
  test('rule 3: a reopened card, and a card added, move a finished plan back to inProgress', async () => {
    const planId = await newPlan();
    const only = await card(planId);
    await put(only.id, 'inProgress');
    await put(only.id, 'done');
    expect((await planRow(planId)).status).toBe('done');
    await put(only.id, 'inProgress');
    expect((await planRow(planId)).status).toBe('inProgress');
    await put(only.id, 'done');
    await card(planId);
    expect((await planRow(planId)).status).toBe('inProgress');
  });

  // Bug caught: a plan with no cards changing.
  test('rule 4: a plan with no card does not change', async () => {
    const planId = await newPlan();
    expect((await planRow(planId)).status).toBe('queued');
  });

  // Bug caught: a plan the owner has not approved, or rejected, moving on its cards.
  test('rule 5: a plan awaiting the owner or rejected never moves', async () => {
    const { default: Task } = await import('../database/models/Task');
    for (const approval of ['pending', 'rejected'] as const) {
      const planId = await newPlan({ approval });
      const row = await Task.create({ userId: user, title: 'card', status: 'inProgress', planId });
      await put(row.id, 'done');
      expect((await planRow(planId)).status).toBe('queued');
    }
  });

  // Bug caught: a card move undoing the status the owner chose, or a reopen not undoing it.
  test('rule 6: a status set by hand survives card moves except a reopen', async () => {
    const planId = await newPlan();
    const only = await card(planId);
    await put(only.id, 'inProgress');
    const { updatePlan } = await import('../modules/board/plans');
    await updatePlan(user, planId, { status: 'queued', version: (await planRow(planId)).version });
    expect(await planRow(planId)).toMatchObject({ status: 'queued', statusByHand: true });
    await put(only.id, 'done');
    expect((await planRow(planId)).status).toBe('queued');
    await updatePlan(user, planId, { status: 'done', version: (await planRow(planId)).version });
    await card(planId);
    expect((await planRow(planId)).status).toBe('done');
    await put(only.id, 'inProgress');
    expect(await planRow(planId)).toMatchObject({ status: 'inProgress', statusByHand: false });
  });

  // Bug caught: an owner edit that does not change the status marking the plan hand-set.
  test('an edit that leaves the status alone does not mark it hand-set', async () => {
    const planId = await newPlan();
    const { updatePlan } = await import('../modules/board/plans');
    await updatePlan(user, planId, { title: 'Renamed', version: (await planRow(planId)).version });
    expect((await planRow(planId)).statusByHand).toBe(false);
  });

  // Bug caught: moving a card between plans leaving the old plan open after its last open card left.
  test('a card moved off a plan lets that plan finish', async () => {
    const [from, to] = [await newPlan(), await newPlan()];
    const [open, closed] = [await card(from), await card(from)];
    await put(closed.id, 'inProgress');
    await put(closed.id, 'done');
    await board.updateTask(user, open.id, { planId: to, version: open.version });
    expect((await planRow(from)).status).toBe('done');
  });
  // Bug caught: two writes naming the same plan each taking the card's foreign-key share lock on the
  // plan row, then each waiting to lock it for the status sync: a deadlock Postgres breaks by
  // aborting one write.
  test('concurrent cards created on one plan, and cards swapped between two plans, all commit', async () => {
    const planId = await newPlan();
    await Promise.all(Array.from({ length: 8 }, () => card(planId)));
    expect((await planRow(planId)).status).toBe('queued');
    const [one, two] = [await newPlan(), await newPlan()];
    const swaps = await Promise.all(
      Array.from({ length: 6 }, async () => {
        const [inOne, inTwo] = [await card(one), await card(two)];
        return [inOne, inTwo] as const;
      }),
    );
    await Promise.all(
      swaps.flatMap(([inOne, inTwo]) => [
        board.updateTask(user, inOne.id, { planId: two, version: inOne.version }),
        board.updateTask(user, inTwo.id, { planId: one, version: inTwo.version }),
      ]),
    );
  });
});
