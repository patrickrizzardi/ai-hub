import type { Transaction } from 'sequelize';
import { Op, QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Task from '../../database/models/Task';
import type { TaskAttributes } from '../../database/models/Task';
import TaskEvent from '../../database/models/TaskEvent';
import { meetsGate, workingStatuses } from '../../../shared/validation/Board';
import type {
  BlockedBy,
  Claim,
  Decision,
  DependencyGate,
  TaskStatus,
} from '../../../shared/validation/Board';
import { publishRowUpdated } from '../library/rowUpdated';
import { escapePromptText } from '../notes/promptText';
import { isReopen, queuePlanSync, settlePlans } from './planStatus';
import { BoardError } from './errors';
import type { MoveActor } from './permission';
import type { SettledRound, VerificationRound } from './verify';
import { viewOfTask, viewsOfTasks } from './views';

/*
 * What every card write shares: locking the row, refusing a stale version with the fresh row, one
 * status change with its history line (refused into work while the card's plan awaits the owner's
 * approval, setStatus), the side effects a status change has on other cards, and the publishing of
 * every card a write touched once its transaction has committed.
 *
 * A write is `inBoardTransaction(userId, work)`: `work` gets a Write holding the transaction and
 * the ids of the cards it changed (`changed`), and whatever it returns is the answer. After the
 * commit every changed card is read again and sent as a `task` rowUpdated, so a client sees the
 * committed row and never one a rollback undid. Cards are locked FOR UPDATE by id, the card the
 * request names first, then the cards its side effects touch in id order.
 *
 * Every status change the write made, side effects included, and every card a dependency's drop
 * flagged, is also handed to the onBoardChanges listeners after the commit, in the order made
 * (sessions/boardWake.ts wakes the watchers with them), and so is every verifier round the write
 * started (verify.ts, launched by sessions/verifiers.ts). A write that rolled back hands over
 * nothing, and a listener's failure fails no write.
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

export type Actor = MoveActor | { kind: 'hub' };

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
      // set when the move is the requeue of a card whose assignee changed (tasks.ts
      // requeueReassigned): the new assignee, null for nobody. The session that held the card is
      // told it lost it (sessions/boardWake.ts), watching the card or not.
      reassignedTo: { agentId: number | null } | null;
    }
  | { kind: 'flagged'; dependencyId: number; dependencyStatus: TaskStatus }
);

export interface Write {
  userId: number;
  transaction: Transaction;
  changed: Set<number>;
  changes: Array<BoardChange>;
  // the verifier rounds the write started (verify.ts startRound), launched after the commit
  verifications: Array<VerificationRound>;
  settled: Array<SettledRound>;
  // the plans whose cards the write changed, settled at the end of its transaction (planStatus.ts):
  // plan id to whether a card was reopened
  planSyncs: Map<number, boolean>;
}

type ChangeListener = (userId: number, changes: ReadonlyArray<BoardChange>) => void;

const changeListeners = new Set<ChangeListener>();

export const onBoardChanges = (listener: ChangeListener): void => {
  changeListeners.add(listener);
};

type RoundListener = (round: VerificationRound) => void;

const roundListeners = new Set<RoundListener>();

// sessions/verifiers.ts launches the sessions of each verifier round a write committed.
export const onVerificationRound = (listener: RoundListener): void => {
  roundListeners.add(listener);
};

type SettledListener = (round: SettledRound) => void;

const settledListeners = new Set<SettledListener>();

export const onVerificationSettled = (listener: SettledListener): void => {
  settledListeners.add(listener);
};

const tellSettled = (rounds: ReadonlyArray<SettledRound>): void => {
  for (const round of rounds) {
    for (const listener of settledListeners) {
      try {
        listener(round);
      } catch (error) {
        console.error(`A settled round listener failed for branch ${round.branch}`, error);
      }
    }
  }
};

const tellRounds = (rounds: ReadonlyArray<VerificationRound>): void => {
  for (const round of rounds) {
    for (const listener of roundListeners) {
      try {
        listener(round);
      } catch (error) {
        console.error(`A verifier round listener failed for card ${round.taskId}`, error);
      }
    }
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
  const verifications: Array<VerificationRound> = [];
  const settled: Array<SettledRound> = [];
  const result = await sequelize.transaction(async (transaction) => {
    const write: Write = {
      userId,
      transaction,
      changed,
      changes,
      verifications,
      settled,
      planSyncs: new Map(),
    };
    const worked = await work(write);
    await settlePlans(write);
    return worked;
  });
  // committed: nothing below may fail the caller, whose write is done
  await committed?.(result).catch((error: unknown) => {
    console.error(`A post-commit step of user ${userId}'s board write failed`, error);
  });
  tellChanges(userId, changes);
  tellRounds(verifications);
  tellSettled(settled);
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

// The statuses a card reaches only once its work has started (finished work included).
const STARTED: ReadonlyArray<TaskStatus> = ['inProgress', 'needsReview', 'inReview', 'done'];

const IN_FLIGHT: ReadonlyArray<TaskStatus> = ['inProgress', 'needsReview', 'inReview'];

// How far up its parents a card's plan is followed for one that holds it; far past any real chain
// (a parent plan's lines have children, which have none), and a stop should a loop ever exist.
const HOLD_DEPTH = 16;

// A plan that holds its cards, and the cards of every plan below it, from starting: the owner has
// not approved it yet, or rejected it (migration 94, planApproval.ts). depth 0 is the card's own plan.
export interface HoldingPlan {
  id: number;
  title: string;
  approval: 'pending' | 'rejected';
  approvalTaskId: number | null;
  depth: number;
}

// The nearest plan, from `planId` up through its parents, that holds its cards, or null.
export const holdingPlan = async (
  write: Write,
  planId: number | null,
): Promise<HoldingPlan | null> => {
  if (planId === null) return null;
  const [held] = await sequelize.query<HoldingPlan>(
    `WITH RECURSIVE "chain" ("id", "depth") AS (
       SELECT CAST(:planId AS BIGINT), 0
       UNION ALL
       SELECT p."parentPlanId", c."depth" + 1 FROM "boardPlans" p JOIN "chain" c ON p."id" = c."id"
        WHERE p."userId" = :userId AND p."parentPlanId" IS NOT NULL AND c."depth" < :limit
     )
     SELECT p."id", p."title", p."approval", p."approvalTaskId", c."depth"
       FROM "chain" c JOIN "boardPlans" p ON p."id" = c."id" AND p."userId" = :userId
      WHERE p."approval" IN ('pending', 'rejected')
      ORDER BY c."depth" LIMIT 1`,
    {
      replacements: { planId, userId: write.userId, limit: HOLD_DEPTH },
      type: QueryTypes.SELECT,
      transaction: write.transaction,
    },
  );
  return held ?? null;
};

// Why a card of a held plan does not start, for whoever tried: the agent is told to stand still.
export const heldText = (taskId: number, cardPlanId: number, held: HoldingPlan): string => {
  const plan = `plan #${held.id} "${escapePromptText(held.title)}"`;
  const whose = held.depth === 0 ? `its ${plan}` : `its plan #${cardPlanId} carries ${plan}, which`;
  if (held.approval === 'rejected') {
    return `Card #${taskId} cannot start: ${whose} was rejected by the owner, so none of its cards start`;
  }
  const card = held.approvalTaskId === null ? '' : ` (card #${held.approvalTaskId})`;
  return `Card #${taskId} cannot start: ${whose} awaits the owner's approval in their Inbox${card}. Do nothing on this card`;
};

export interface StatusChange {
  to: TaskStatus;
  actor: Actor;
  note: string | null;
  blockedBy?: BlockedBy;
  // the session an agent's move into inProgress records on the card
  acceptedSessionId?: string;
  // the owner's answer to a wait on them (moves.ts askerOf)
  answers?: Answer;
  // the card's assignee changed while it was inProgress; the new assignee (tasks.ts requeueReassigned)
  reassignedTo?: { agentId: number | null };
  // the parked card's trigger just fired
  fired?: boolean;
  // what an agent claimed in finishing the card (moves.ts checkedClaims); kept on the card
  claims?: Array<Claim>;
  // when the move happened, for a move the hub records after the fact (planning/ranBefore.ts); left
  // out, now
  at?: Date;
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

/*
 * Moves a locked card to a status, writing its history line; bumps the version, and brings the
 * card's plan up to date with its cards (planStatus.ts queuePlanSync). Every status change
 * of every path (a move, an accept, the hub's own) comes through here, so this is where a card of a
 * plan the owner has not approved is refused any start: a move into one the work reaches (STARTED)
 * from any status but one already under way (IN_FLIGHT; a done card reopened included), whoever makes it, answers 409 with the card (holdingPlan, heldText).
 */
export const setStatus = async (write: Write, task: Task, change: StatusChange): Promise<void> => {
  const { to, actor, note } = change;
  const from = task.status;
  if (STARTED.includes(to) && !IN_FLIGHT.includes(from) && task.planId !== null) {
    const held = await holdingPlan(write, task.planId);
    if (held !== null) throw await taskConflict(write, task, heldText(task.id, task.planId, held));
  }
  const heldBy = task.acceptedSessionId;
  const now = change.at ?? new Date();
  // who a card moved into blocked waits on; the card and its history line record the same
  const blockedBy = to === 'blocked' ? (change.blockedBy ?? 'lead') : null;
  await task.update(
    {
      status: to,
      statusChangedAt: now,
      version: task.version + 1,
      // leaving inProgress clears the accepting session (a check holds it to inProgress)
      acceptedSessionId:
        to === 'inProgress' ? (change.acceptedSessionId ?? task.acceptedSessionId) : null,
      blockedBy,
      blockedReason: to === 'blocked' ? note : null,
      ...spentTrigger(task, to),
      triggerFiredAt: triggerFiredAtAfter(task, change, now),
      dependencyFlag: workingStatuses.includes(to) ? task.dependencyFlag : false,
      // a card someone moved has been decided about: the hub no longer queues it (migration 64)
      queueWhenReady: false,
      ...(change.claims === undefined ? {} : { claims: change.claims }),
    },
    { transaction: write.transaction },
  );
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
      blockedBy,
      at: now,
    },
    { transaction: write.transaction },
  );
  write.changed.add(task.id);
  // the plan follows its cards in this same transaction, once the write's cards are all locked
  // (planStatus.ts)
  queuePlanSync(write, task.planId, { reopened: isReopen(from, to) });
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
    reassignedTo: change.reassignedTo ?? null,
  });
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
      if (workingStatuses.includes(dependent.status) && !dependent.dependencyFlag) {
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
