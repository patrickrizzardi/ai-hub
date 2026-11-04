import type { Transaction, WhereOptions } from 'sequelize';
import { Op, QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Task from '../../database/models/Task';
import type { TaskAttributes } from '../../database/models/Task';
import TaskEvent from '../../database/models/TaskEvent';
import type { TaskEventAttributes } from '../../database/models/TaskEvent';
import { meetsGate } from '../../../shared/validation/Board';
import type {
  BlockedBy,
  Decision,
  DependencyGate,
  TaskStatus,
} from '../../../shared/validation/Board';
import { publishRowUpdated } from '../library/rowUpdated';
import { settleBriefMode } from './briefMode';
import { BoardError } from './errors';
import type { MoveActor } from './permission';
import { viewOfTask, viewsOfTasks } from './views';

/*
 * What every card write shares: locking the row, refusing a stale version with the fresh row, one
 * status change with its history line, the side effects a status change has on other cards, and
 * the publishing of every card a write touched once its transaction has committed.
 *
 * A write is `inBoardTransaction(userId, work)`: `work` gets a Write holding the transaction and
 * the ids of the cards it changed (`changed`), and whatever it returns is the answer. After the
 * commit every changed card is read again and sent as a `task` rowUpdated, so a client sees the
 * committed row and never one a rollback undid. Cards are locked FOR UPDATE by id, the card the
 * request names first, then the cards its side effects touch in id order.
 *
 * Every status change the write made, side effects included, and every card a dependency's drop
 * flagged, is also handed to the onBoardChanges listeners after the commit, in the order made
 * (sessions/boardWake.ts wakes the watchers with them). The acceptance check runs the write started
 * (checks.ts) are handed to the onCheckRunsQueued listener the same way (checks/runner.ts runs
 * them). A write that rolled back hands over nothing, and a listener's failure fails no write.
 *
 * A history line with the same status on both sides is a note, not a move (writeNote: a card's
 * checks or risk changed, its checks started again): the readers of moves into blocked skip it.
 */

// The session a wait on the owner is answered to (moves.ts askerOf), and the owner's decision
// when the move carried one (a move out of blocked to anything but inProgress carries none).
export interface Answer {
  sessionId: string;
  handedBack: boolean;
  decision: Decision | null;
  // the owner's note on a rejection
  note: string | null;
}

type Actor = MoveActor | { kind: 'hub' };

export interface Notice {
  sessionId: string;
  text: string;
}

// What a watcher of a card is woken by: a status change, as made, who made it and why, and the
// session that held the card before it (its acceptedSessionId); or the card flagged because a card
// it depends on fell back below the gate, by that card's mover.
export type BoardChange = { taskId: number; title: string; planId: number | null; actor: Actor } & (
  | {
      kind: 'moved';
      from: TaskStatus;
      to: TaskStatus;
      note: string | null;
      heldBy: string | null;
      // the owner answering a wait on them: the session that blocked the card, when it still
      // exists, and whether the card was handed back to it (moves.ts)
      answers: Answer | null;
      // a hub message for one session about this move, which it gets instead of its watcher line
      // (an acceptance check run's failure, to the session that finished the card: checks.ts)
      notice: Notice | null;
    }
  | { kind: 'flagged'; dependencyId: number; dependencyStatus: TaskStatus }
);

export interface Write {
  userId: number;
  transaction: Transaction;
  changed: Set<number>;
  changes: Array<BoardChange>;
  // the acceptance check runs this write started (checks.ts startRun), run once it commits
  runs: Array<number>;
}

type ChangeListener = (userId: number, changes: ReadonlyArray<BoardChange>) => void;

const changeListeners = new Set<ChangeListener>();

export const onBoardChanges = (listener: ChangeListener): void => {
  changeListeners.add(listener);
};

type RunsListener = (userId: number, runIds: ReadonlyArray<number>) => void;

let runsListener: RunsListener | null = null;

// The one runner of acceptance checks (checks/runner.ts); a second registration replaces it.
export const onCheckRunsQueued = (listener: RunsListener): void => {
  runsListener = listener;
};

const tellRuns = (userId: number, runIds: ReadonlyArray<number>): void => {
  if (runIds.length === 0) return;
  if (runsListener === null) {
    console.error(`No check runner is registered for runs ${runIds.join(', ')} of user ${userId}`);
    return;
  }
  try {
    runsListener(userId, runIds);
  } catch (error) {
    console.error(`Starting check runs of user ${userId} failed`, error);
  }
};

const tellChanges = (userId: number, changes: ReadonlyArray<BoardChange>): void => {
  if (changes.length === 0) return;
  for (const listener of changeListeners) {
    try {
      listener(userId, changes);
    } catch (error) {
      console.error(`A board status listener failed for user ${userId}`, error);
    }
  }
};

// `committed` runs after the commit and before the changes are told, with the work's result: what
// it sets up (the default watch of an accept) is seen by the watchers lookup of that same telling.
// It never fails the write, which is done.
export const inBoardTransaction = async <T>(
  userId: number,
  work: (write: Write) => Promise<T>,
  committed?: (result: T) => Promise<void>,
): Promise<T> => {
  const changed = new Set<number>();
  const changes: Array<BoardChange> = [];
  const runs: Array<number> = [];
  const result = await sequelize.transaction(async (transaction) =>
    work({ userId, transaction, changed, changes, runs }),
  );
  // committed: nothing below may fail the caller, whose write is done
  await committed?.(result).catch((error: unknown) => {
    console.error(`A post-commit step of user ${userId}'s board write failed`, error);
  });
  tellChanges(userId, changes);
  tellRuns(userId, runs);
  await publishTasks(userId, [...changed]).catch((error: unknown) => {
    console.error(`Publishing the cards user ${userId} changed failed`, error);
  });
  return result;
};

// Reads the cards fresh and tells the user's open clients; the publish itself never throws
// (rowUpdated.ts), the read can.
export const publishTasks = async (userId: number, ids: ReadonlyArray<number>): Promise<void> => {
  if (ids.length === 0) return;
  const tasks = await Task.findAll({
    where: { userId, id: { [Op.in]: [...ids] } },
    order: [['id', 'ASC']],
  });
  for (const row of await viewsOfTasks(userId, tasks)) {
    publishRowUpdated(userId, { type: 'rowUpdated', kind: 'task', row });
  }
};

// The fields of `fields` that are set. With exactOptionalPropertyTypes an optional field that
// holds undefined is not the same as one left out, and a model update must get the latter.
export const defined = <T extends object>(
  fields: T,
): { [K in keyof T]?: Exclude<T[K], undefined> } =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };

export const lockTask = async (write: Write, id: number): Promise<Task> => {
  const task = await Task.findOne({
    where: { id, userId: write.userId },
    transaction: write.transaction,
    lock: write.transaction.LOCK.UPDATE,
  });
  if (task === null) throw new BoardError('Card not found', 'notFound');
  return task;
};

// 409 with the card as it is now.
export const taskConflict = async (
  write: Write,
  task: Task,
  message: string,
): Promise<BoardError> =>
  new BoardError(message, 'conflict', await viewOfTask(write.userId, task, write.transaction));

export const assertVersion = async (
  write: Write,
  task: Task,
  version: number | undefined,
): Promise<void> => {
  if (version !== undefined && version !== task.version) {
    throw await taskConflict(write, task, 'This card changed since you loaded it');
  }
};

// Ids of the cards `taskId` depends on that are not at the gate, ascending.
export const unmetDependencies = async (
  write: Write,
  taskId: number,
  gate: DependencyGate,
): Promise<Array<number>> => {
  const rows = await sequelize.query<{ id: number; status: TaskStatus }>(
    `SELECT t."id", t."status" FROM "taskDependencies" d
       JOIN "tasks" t ON t."id" = d."dependsOnId" AND t."userId" = d."userId"
      WHERE d."taskId" = :taskId AND d."userId" = :userId
      ORDER BY t."id"`,
    {
      replacements: { taskId, userId: write.userId },
      type: QueryTypes.SELECT,
      transaction: write.transaction,
    },
  );
  return rows.filter((row) => !meetsGate(row.status, gate)).map((row) => row.id);
};

// Every move into inProgress waits for the card's dependencies to reach the gate.
export const assertDependenciesMet = async (
  write: Write,
  task: Task,
  gate: DependencyGate,
): Promise<void> => {
  const unmet = await unmetDependencies(write, task.id, gate);
  if (unmet.length > 0) {
    throw await taskConflict(
      write,
      task,
      `Waiting on ${unmet.map((id) => `#${id}`).join(', ')}, not yet at ${gate}`,
    );
  }
};

// A card that was accepted and not finished: a dependency falling back below the gate flags it.
const WORKING: ReadonlyArray<TaskStatus> = ['inProgress', 'needsReview', 'inReview', 'blocked'];

export interface StatusChange {
  to: TaskStatus;
  actor: Actor;
  note: string | null;
  blockedBy?: BlockedBy;
  // the session an agent's move into inProgress records on the card
  acceptedSessionId?: string;
  // the owner's answer to a wait on them (moves.ts askerOf)
  answers?: Answer;
  // the parked card's trigger just fired
  fired?: boolean;
  // a hub message for one session about this move (BoardChange)
  notice?: Notice;
}

// Parking again starts the trigger afresh; a fired trigger keeps its mark on the backlog card.
const triggerFiredAtAfter = (task: Task, change: StatusChange, now: Date): Date | null => {
  if (change.fired === true) return now;
  return change.to === 'parked' ? null : task.triggerFiredAt;
};

// A date or file trigger that has fired is spent: its time has passed or its commit has landed, so
// re-arming it on a return to parked would fire it again at the next sweep. Parking such a card
// again clears the trigger, and the next one is set fresh. A cardDone trigger stays, as it waits
// for an event that has to happen again.
const spentTrigger = (task: Task, to: TaskStatus): Partial<TaskAttributes> =>
  to === 'parked' &&
  task.triggerFiredAt !== null &&
  (task.triggerKind === 'date' || task.triggerKind === 'fileChange')
    ? {
        triggerKind: null,
        triggerText: null,
        triggerAt: null,
        triggerPath: null,
        triggerSinceSha: null,
      }
    : {};

// A card leaving blocked while its backbrief still waits (backbrief.ts answers it before the move,
// so a wait still open here ended some other way): the backbrief is marked withdrawn, so nothing
// reads the card as waiting on its leader once it is not blocked, and setStatus settles the
// accepting session's mode once it is (briefMode.ts).
const withdrawnBrief = (task: Task, to: TaskStatus): Partial<TaskAttributes> =>
  to !== 'blocked' && task.backbrief?.state === 'waiting'
    ? { backbrief: { ...task.backbrief, state: 'withdrawn' } }
    : {};

// Moves a locked card to a status, writing its history line; bumps the version.
export const setStatus = async (write: Write, task: Task, change: StatusChange): Promise<void> => {
  const { to, actor, note } = change;
  const from = task.status;
  const heldBy = task.acceptedSessionId;
  const now = new Date();
  const withdrawn = withdrawnBrief(task, to);
  await task.update(
    {
      status: to,
      statusChangedAt: now,
      version: task.version + 1,
      // leaving inProgress clears the accepting session (a check holds it to inProgress)
      acceptedSessionId:
        to === 'inProgress' ? (change.acceptedSessionId ?? task.acceptedSessionId) : null,
      blockedBy: to === 'blocked' ? (change.blockedBy ?? 'lead') : null,
      blockedReason: to === 'blocked' ? note : null,
      ...spentTrigger(task, to),
      triggerFiredAt: triggerFiredAtAfter(task, change, now),
      dependencyFlag: WORKING.includes(to) ? task.dependencyFlag : false,
      // a card someone moved has been decided about: the hub no longer queues it (migration 64)
      queueWhenReady: false,
      ...withdrawn,
    },
    { transaction: write.transaction },
  );
  const ended = withdrawn.backbrief ?? null;
  if (ended !== null) await settleBriefMode(write, ended.sessionId);
  await TaskEvent.create(
    {
      taskId: task.id,
      userId: write.userId,
      fromStatus: from,
      toStatus: to,
      actorKind: actor.kind,
      actorAgentId: actor.kind === 'agent' ? actor.agentId : null,
      actorSessionId: actor.kind === 'agent' ? actor.sessionId : null,
      note,
      at: now,
    },
    { transaction: write.transaction },
  );
  write.changed.add(task.id);
  write.changes.push({
    kind: 'moved',
    taskId: task.id,
    title: task.title,
    planId: task.planId,
    actor,
    from,
    to,
    note,
    heldBy,
    answers: change.answers ?? null,
    notice: change.notice ?? null,
  });
};

// Whether the card waits on its leader's answer to the backbrief its worker accepted it with
// (backbrief.ts): no agent but a lead of its assignee moves it out of blocked (permission.ts).
export const awaitsBrief = (task: Task): boolean =>
  task.status === 'blocked' && task.backbrief?.state === 'waiting';

// The history lines that moved a card into blocked: a note written while it was blocked is not one.
export const INTO_BLOCKED: WhereOptions<TaskEventAttributes> = {
  toStatus: 'blocked',
  fromStatus: { [Op.ne]: 'blocked' },
};

// A history line that is not a move (see the header): the card stays where it is, and nobody is
// woken by it.
export const writeNote = async (
  write: Write,
  task: Task,
  actor: Actor,
  note: string,
): Promise<void> => {
  await TaskEvent.create(
    {
      taskId: task.id,
      userId: write.userId,
      fromStatus: task.status,
      toStatus: task.status,
      actorKind: actor.kind,
      actorAgentId: actor.kind === 'agent' ? actor.agentId : null,
      actorSessionId: actor.kind === 'agent' ? actor.sessionId : null,
      note,
      at: new Date(),
    },
    { transaction: write.transaction },
  );
};

// A parked card's trigger fired: the hub moves it to backlog with triggerFiredAt set, and `why` is
// its history line. Every kind of trigger fires through here, so each wakes watchers and is
// published like any move.
export const fireTrigger = async (write: Write, task: Task, why: string): Promise<void> => {
  await setStatus(write, task, { to: 'backlog', actor: { kind: 'hub' }, note: why, fired: true });
};

const dependentsOf = async (write: Write, taskId: number): Promise<Array<Task>> => {
  const rows = await sequelize.query<{ taskId: number }>(
    `SELECT "taskId" FROM "taskDependencies" WHERE "dependsOnId" = :taskId AND "userId" = :userId`,
    {
      replacements: { taskId, userId: write.userId },
      type: QueryTypes.SELECT,
      transaction: write.transaction,
    },
  );
  if (rows.length === 0) return [];
  return Task.findAll({
    where: { userId: write.userId, id: { [Op.in]: rows.map((row) => row.taskId) } },
    order: [['id', 'ASC']],
    transaction: write.transaction,
    lock: write.transaction.LOCK.UPDATE,
  });
};

/*
 * What a card's new status does to other cards:
 *  - reaching done fires the cardDone trigger of every parked card waiting on it: each moves to
 *    backlog with triggerFiredAt set, a history line by the hub;
 *  - a card falling from at-the-gate to below it flags each dependent that is working
 *    (dependencyFlag), and a card rising to the gate clears the flag of each dependent whose
 *    dependencies are all at the gate again. A flag raised is a change its watchers are woken by,
 *    made by whoever made the move that raised it (the move setStatus just recorded);
 *  - a card rising to the gate queues each dependent a plan made to wait in the backlog for its
 *    dependencies (queueWhenReady, migration 64) whose dependencies are now all at the gate: the hub
 *    moves it to queued, its history line naming this card. Nothing else moves.
 */
export const applySideEffects = async (
  write: Write,
  task: Task,
  from: TaskStatus,
  gate: DependencyGate,
): Promise<void> => {
  const { status: to } = task;
  if (to === 'done' && from !== 'done') {
    const waiting = await Task.findAll({
      where: {
        userId: write.userId,
        status: 'parked',
        triggerKind: 'cardDone',
        triggerTaskId: task.id,
        triggerFiredAt: null,
      },
      order: [['id', 'ASC']],
      transaction: write.transaction,
      lock: write.transaction.LOCK.UPDATE,
    });
    for (const parked of waiting) await fireTrigger(write, parked, `Card #${task.id} reached done`);
  }
  const was = meetsGate(from, gate);
  const is = meetsGate(to, gate);
  if (was === is) return;
  const actor = write.changes.findLast((change) => change.taskId === task.id)?.actor ?? {
    kind: 'hub',
  };
  for (const dependent of await dependentsOf(write, task.id)) {
    if (was && !is) {
      if (WORKING.includes(dependent.status) && !dependent.dependencyFlag) {
        await bumpFlag(write, dependent, true);
        write.changes.push({
          kind: 'flagged',
          taskId: dependent.id,
          title: dependent.title,
          planId: dependent.planId,
          actor,
          dependencyId: task.id,
          dependencyStatus: to,
        });
      }
    } else {
      if (
        dependent.dependencyFlag &&
        (await unmetDependencies(write, dependent.id, gate)).length === 0
      ) {
        await bumpFlag(write, dependent, false);
      }
      await queueIfReady(
        write,
        dependent,
        gate,
        `Card #${task.id}, the last card it waited on, reached ${to}`,
      );
    }
  }
};

// Queues a card a plan left waiting in the backlog (queueWhenReady) once every card it depends on is
// at the gate, as the hub, `why` its history line; nothing for any other card.
export const queueIfReady = async (
  write: Write,
  task: Task,
  gate: DependencyGate,
  why: string,
): Promise<void> => {
  if (!task.queueWhenReady || task.status !== 'backlog') return;
  if ((await unmetDependencies(write, task.id, gate)).length > 0) return;
  await setStatus(write, task, { to: 'queued', actor: { kind: 'hub' }, note: why });
  await applySideEffects(write, task, 'backlog', gate);
};

const bumpFlag = async (write: Write, task: Task, flag: boolean): Promise<void> => {
  await task.update(
    { dependencyFlag: flag, version: task.version + 1 },
    { transaction: write.transaction },
  );
  write.changed.add(task.id);
};
