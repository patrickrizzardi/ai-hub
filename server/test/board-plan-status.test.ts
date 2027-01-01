import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fc from 'fast-check';
import { assertProperty } from '../../shared/utils/assertProperty';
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
 * the first block holds the pure decision to its rules as properties, and the second the writes through
 * the move engine over the real migrations, so the plan moves in the card's transaction. Run with the
 * compose stack up: see harness.ts.
 */

describe('nextPlanStatus', () => {
  const planStatus = fc.constantFrom<TaskStatus>(
    'backlog',
    'queued',
    'inProgress',
    'needsReview',
    'inReview',
    'blocked',
    'parked',
    'done',
    'cancelled',
  );
  const planState = fc.record<PlanState>({
    status: planStatus,
    statusByHand: fc.boolean(),
    approval: fc.constantFrom('pending', 'approved', 'rejected', null),
  });
  const cardCounts = fc
    .record({
      done: fc.nat(4),
      cancelled: fc.nat(4),
      working: fc.nat(4),
      open: fc.nat(4),
    })
    .map(({ done, cancelled, working, open }): CardCounts => ({
      total: done + cancelled + working + open,
      closed: done + cancelled,
      done,
      started: done + working,
    }));
  const CLOSED: ReadonlyArray<TaskStatus> = ['done', 'cancelled'];
  const HUB_DERIVED: ReadonlyArray<TaskStatus> = ['backlog', 'queued', 'inProgress'];

  test("High: a plan finishing with an open card, finishing done with nothing done, staying open after every card closed, moving on a hand-set status without a reopen, or moving when unapproved, empty or not the hub's", () => {
    assertProperty(
      fc.property(planState, cardCounts, fc.boolean(), (state, counts, reopened) => {
        const next = nextPlanStatus(state, counts, reopened);
        const allClosed = counts.closed === counts.total;
        const unmoved =
          state.approval === 'pending' ||
          state.approval === 'rejected' ||
          counts.total === 0 ||
          (!CLOSED.includes(state.status) && !HUB_DERIVED.includes(state.status));
        if (unmoved) return next === null;
        if (next === state.status) return false;
        if (state.statusByHand && !reopened) return next === null;
        if (next === 'done') return allClosed && counts.done > 0;
        if (next === 'cancelled') return allClosed && counts.done === 0;
        if (next === 'inProgress') {
          return CLOSED.includes(state.status)
            ? !allClosed
            : !allClosed && counts.started > 0 && state.status !== 'inProgress';
        }
        if (next !== null) return false;
        return (
          state.statusByHand ||
          !allClosed ||
          state.status === (counts.done > 0 ? 'done' : 'cancelled')
        );
      }),
    );
  });

  test('High: a plan the hub moved that the same cards would move again', () => {
    assertProperty(
      fc.property(planState, cardCounts, fc.boolean(), (state, counts, reopened) => {
        const next = nextPlanStatus(state, counts, reopened);
        if (next === null) return true;
        const settled: PlanState = { ...state, status: next, statusByHand: false };
        return nextPlanStatus(settled, counts, reopened) === null;
      }),
    );
  });

  test('High: a plan whose every card closed and whose status the hub derives ending anything but finished', () => {
    assertProperty(
      fc.property(
        planState.filter(
          ({ status, statusByHand, approval }) =>
            !statusByHand &&
            approval !== 'pending' &&
            approval !== 'rejected' &&
            (CLOSED.includes(status) || HUB_DERIVED.includes(status)),
        ),
        cardCounts.filter(({ total, closed }) => total > 0 && total === closed),
        (state, counts) =>
          (nextPlanStatus(state, counts, false) ?? state.status) ===
          (counts.done > 0 ? 'done' : 'cancelled'),
      ),
    );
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
let newPlan: (fields?: {
  approval?: 'pending' | 'rejected' | 'approved';
  parentPlanId?: number;
}) => Promise<number>;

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

describe('a card write tells the open clients the rollup of its plan and of every plan above it', () => {
  test('Medium: a card created, started and closed under a child plan pushes the child and each ancestor with the fresh rollup, though their stored status did not move (catches: the Plan page keeping stale counts and filter states until a reload because only a plan whose own status moved was published)', async () => {
    const top = await newPlan();
    const middle = await newPlan({ parentPlanId: top });
    const leaf = await newPlan({ parentPlanId: middle });
    const lastRollup = (planId: number): unknown =>
      published
        .filter((m) => m.kind === 'boardPlan' && m.row.id === planId)
        .map((m) => (m.kind === 'boardPlan' ? m.row.rollup : null))
        .at(-1);
    published = [];
    const first = await card(leaf);
    for (const planId of [top, middle, leaf]) {
      expect(lastRollup(planId)).toEqual({ state: 'notStarted', cards: 1, cardsDone: 0 });
    }
    const second = await card(leaf);
    await put(first.id, 'inProgress');
    await put(second.id, 'inProgress');
    await put(first.id, 'done');
    for (const planId of [top, middle, leaf]) {
      expect(lastRollup(planId)).toEqual({ state: 'doing', cards: 2, cardsDone: 1 });
    }
    await put(second.id, 'cancelled');
    for (const planId of [top, middle, leaf]) {
      expect(lastRollup(planId)).toEqual({ state: 'done', cards: 1, cardsDone: 1 });
    }
  });
});

describe('a card move moves its plan in the same write', () => {
  test("High: rule 1: the first card to start moves the plan to inProgress, and is published (bug: a plan that stays queued while its cards are being worked, or one that does not tell the owner's open clients it moved)", async () => {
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

  test('High: rule 2: the last card closing moves the plan to done and tells its watchers (bug: a plan that stays open after its last card closed, a plan finished with an open card, or its watchers never told)', async () => {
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

  test('High: rule 2: every card cancelled ends the plan cancelled (bug: a plan whose every card was cancelled ending done)', async () => {
    const planId = await newPlan();
    const [first, second] = [await card(planId), await card(planId)];
    await put(first.id, 'cancelled');
    await put(second.id, 'cancelled');
    expect((await planRow(planId)).status).toBe('cancelled');
  });

  test('High: rule 3: a reopened card, and a card added, move a finished plan back to inProgress (bug: a reopened card leaving its plan done, or a card added to a finished plan leaving it finished)', async () => {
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

  test('High: rule 4: a plan with no card does not change (bug: a plan with no cards changing)', async () => {
    const planId = await newPlan();
    expect((await planRow(planId)).status).toBe('queued');
  });

  test('High: rule 5: a plan awaiting the owner or rejected never moves (bug: a plan the owner has not approved, or rejected, moving on its cards)', async () => {
    const { default: Task } = await import('../database/models/Task');
    for (const approval of ['pending', 'rejected'] as const) {
      const planId = await newPlan({ approval });
      const row = await Task.create({ userId: user, title: 'card', status: 'inProgress', planId });
      await put(row.id, 'done');
      expect((await planRow(planId)).status).toBe('queued');
    }
  });

  test('High: rule 6: a status set by hand survives card moves except a reopen (bug: a card move undoing the status the owner chose, or a reopen not undoing it)', async () => {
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

  test('High: an edit that leaves the status alone does not mark it hand-set (bug: an owner edit that does not change the status marking the plan hand-set)', async () => {
    const planId = await newPlan();
    const { updatePlan } = await import('../modules/board/plans');
    await updatePlan(user, planId, { title: 'Renamed', version: (await planRow(planId)).version });
    expect((await planRow(planId)).statusByHand).toBe(false);
  });

  test('High: a card moved off a plan lets that plan finish (bug: moving a card between plans leaving the old plan open after its last open card left)', async () => {
    const [from, to] = [await newPlan(), await newPlan()];
    const [open, closed] = [await card(from), await card(from)];
    await put(closed.id, 'inProgress');
    await put(closed.id, 'done');
    await board.updateTask(user, open.id, { planId: to, version: open.version });
    expect((await planRow(from)).status).toBe('done');
  });
  test("High: concurrent cards created on one plan, and cards swapped between two plans, all commit (bug: two writes naming the same plan each taking the card's foreign-key share lock on the plan row, then each waiting to lock it for the status sync: a deadlock Postgres breaks by aborting one write)", async () => {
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
