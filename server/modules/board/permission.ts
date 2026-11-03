import { Op } from 'sequelize';
import BoardGrant from '../../database/models/BoardGrant';
import TaskEvent from '../../database/models/TaskEvent';
import type { TaskStatus } from '../../../shared/validation/Board';
import type Task from '../../database/models/Task';
import { delegateReach } from '../org/reach';
import { BoardError } from './errors';
import { sightOf } from './visibility';
import { awaitsBrief, INTO_BLOCKED, taskConflict } from './write';
import type { Write } from './write';

/*
 * Who may make a move, and who may edit a card. The one place the answer is decided, so the hub
 * tools and the REST route ask the same functions. Both run inside the board's write transaction,
 * on the locked card, so the answer is about the card as it is when the write happens.
 *
 * The owner may make any move. An agent may make one when one of these holds
 * (.claude/plans/board-contract.md, "Moves"):
 *  - accept: via 'accept' (accept_task), the card is queued and assigned to the agent;
 *  - assignee: the card is the agent's own, and goes inProgress to needsReview, blocked or done, or
 *    blocked to inProgress when the agent was the one who blocked it;
 *  - lead: the card's assignee is in the agent's delegate reach (org/reach.ts), and the move is any
 *    pair of statuses but queued to inProgress;
 *  - grant: the agent holds a boardGrants row on the card's current status, and the move is out of
 *    it to any status but inProgress from queued.
 * A card blocked with blockedBy patrick waits on the owner: no agent rule moves it out of blocked,
 * the assignee's own unblock and a lead's move included. A card waiting on its lead's answer to its
 * worker's backbrief (backbrief.ts) leaves blocked only by a lead of its assignee (never the
 * assignee itself, nor a grant holder) or the owner.
 * An agent's move to done starts from inProgress, needsReview or inReview; done is finished work,
 * and dropping a card is cancelled.
 * Starting a queued card is accept_task alone, for every agent, so no lead or grant starts work on
 * another agent's behalf. A refused move answers 409 with the card as it is.
 *
 * Editing a card's fields, checklist and dependencies (assertMayEdit) is the card's assignee (not
 * while the card waits on its leader's answer to the assignee's backbrief), its lead, the agent that
 * created it, or an agent holding a grant on its current status. Seeing a card
 * (visibility.ts) is wider than either: a dependency of your card is visible and not yours to edit.
 *
 * The card's assignee and dependencies decide who may move it and when, so an agent changes them
 * only as a lead (assertMayAssign, assertMayDepend, "Assignee and dependencies" of the contract).
 */

export type MoveActor = { kind: 'owner' } | { kind: 'agent'; agentId: number; sessionId: string };

export type MoveVia = 'move' | 'accept';

// The assignee's moves out of inProgress.
const FINISHING: ReadonlyArray<TaskStatus> = ['needsReview', 'blocked', 'done'];

// Where an agent's move to done may start: finished work. Dropping work is cancelled.
const DONE_FROM: ReadonlyArray<TaskStatus> = ['inProgress', 'needsReview', 'inReview'];

export const isLead = async (userId: number, agentId: number, task: Task): Promise<boolean> => {
  if (task.assignedAgentId === null) return false;
  const { targets } = await delegateReach(userId, agentId);
  return targets.some((target) => target.agentId === task.assignedAgentId);
};

const holdsGrant = async (write: Write, agentId: number, status: TaskStatus): Promise<boolean> =>
  (await BoardGrant.count({
    where: { userId: write.userId, agentId, status },
    transaction: write.transaction,
  })) > 0;

// Whether the card's latest move into blocked was this agent's own.
const blockedItself = async (write: Write, agentId: number, task: Task): Promise<boolean> => {
  const latest = await TaskEvent.findOne({
    where: { taskId: task.id, userId: write.userId, ...INTO_BLOCKED },
    order: [
      ['at', 'DESC'],
      ['id', 'DESC'],
    ],
    transaction: write.transaction,
  });
  return latest?.actorKind === 'agent' && latest.actorAgentId === agentId;
};

const refusal = async (write: Write, task: Task, message: string): Promise<never> => {
  throw await taskConflict(write, task, message);
};

/*
 * The cards no ordinary rule moves out of blocked: one waiting on Patrick (the owner alone), and one
 * waiting on a lead's answer to its worker's backbrief (a lead of its assignee, never the assignee
 * itself, or the owner). 'allowed' for such a lead, the refusal's text for anyone else, null for a
 * card that waits on neither.
 */
const waitingRule = async (
  write: Write,
  agentId: number,
  task: Task,
): Promise<'allowed' | string | null> => {
  const label = `card #${task.id}`;
  if (task.status === 'blocked' && task.blockedBy === 'patrick') {
    return `${label} waits on Patrick; only the owner moves it out of blocked`;
  }
  if (!awaitsBrief(task)) return null;
  if (task.assignedAgentId !== agentId && (await isLead(write.userId, agentId, task))) {
    return 'allowed';
  }
  return `${label} waits on a lead's answer to its worker's backbrief; only a lead of its assignee or the owner moves it out of blocked`;
};

export const assertMoveAllowed = async (
  write: Write,
  actor: MoveActor,
  task: Task,
  move: { to: TaskStatus; via: MoveVia },
): Promise<void> => {
  if (actor.kind === 'owner') return;
  const { to, via } = move;
  const { agentId } = actor;
  const from = task.status;
  const label = `card #${task.id}`;
  if (via === 'accept') {
    if (task.assignedAgentId !== agentId) {
      return refusal(write, task, `Only the agent ${label} is assigned to can accept it`);
    }
    if (from !== 'queued') {
      return refusal(
        write,
        task,
        from === 'inProgress'
          ? `${label} is already accepted`
          : `${label} is ${from}; only a queued card can be accepted`,
      );
    }
    return;
  }
  if (to === 'done' && !DONE_FROM.includes(from)) {
    return refusal(
      write,
      task,
      `${label} is ${from}, so it has no finished work to be done; move it to cancelled to drop it`,
    );
  }
  if (from === 'queued' && to === 'inProgress') {
    return refusal(
      write,
      task,
      `${label} is started with accept_task by the agent it is assigned to`,
    );
  }
  const waiting = await waitingRule(write, agentId, task);
  if (waiting === 'allowed') return;
  if (waiting !== null) return refusal(write, task, waiting);
  if (task.assignedAgentId === agentId) {
    if (from === 'inProgress' && FINISHING.includes(to)) return;
    if (from === 'blocked' && to === 'inProgress' && (await blockedItself(write, agentId, task))) {
      return;
    }
  }
  if (await isLead(write.userId, agentId, task)) return;
  if (await holdsGrant(write, agentId, from)) return;
  return refusal(write, task, `You cannot move ${label} from ${from} to ${to}`);
};

// Whether an agent that sees the card may change it: its assignee, its lead, its creator, or a
// holder of a grant on its current status. Never its assignee while the card waits on the leader's
// answer to the assignee's backbrief, so the card the leader approves is the card the brief
// described.
export const assertMayEdit = async (write: Write, actor: MoveActor, task: Task): Promise<void> => {
  if (actor.kind === 'owner') return;
  const { agentId } = actor;
  if (task.assignedAgentId === agentId) {
    if (awaitsBrief(task)) {
      return refusal(
        write,
        task,
        `card #${task.id} waits on your leader's answer to your backbrief, so you cannot change it until it is answered`,
      );
    }
    return;
  }
  if (await isLead(write.userId, agentId, task)) return;
  if (await holdsGrant(write, agentId, task.status)) return;
  if (await createdBy(write, agentId, task)) return;
  return refusal(write, task, `You cannot change card #${task.id}`);
};

const createdBy = async (write: Write, agentId: number, task: Task): Promise<boolean> =>
  (await TaskEvent.count({
    where: {
      taskId: task.id,
      userId: write.userId,
      actorAgentId: agentId,
      fromStatus: { [Op.is]: null },
    },
    transaction: write.transaction,
  })) > 0;

const reportsOf = async (userId: number, agentId: number): Promise<ReadonlySet<number>> =>
  new Set((await delegateReach(userId, agentId)).targets.map((target) => target.agentId));

// A new assignee (null clears) for a card whose current assignee is `current` (null for a new
// card): the owner may; an agent only when its delegate reach covers both. `task` is the locked
// card, absent on create.
export const assertMayAssign = async (
  write: Write,
  actor: MoveActor,
  task: Task | null,
  next: number | null,
): Promise<void> => {
  if (actor.kind === 'owner') return;
  const current = task?.assignedAgentId ?? null;
  if (next === current) return;
  const reports = await reportsOf(write.userId, actor.agentId);
  const covered =
    (current === null || reports.has(current)) && (next === null || reports.has(next));
  if (covered) return;
  const message = 'Only a lead assigns a card, and only to an agent it leads';
  if (task === null) throw new BoardError(message, 'invalid');
  return refusal(write, task, message);
};

// New dependencies for a card: the owner may. An agent only as the card's lead (its delegate reach
// covers the assignee) or as the creator of the still-unassigned card, and only naming cards it
// sees; one it does not see answers "Card not found", as a missing one does. `task` is the locked
// card, absent on create, where the assignee was checked by assertMayAssign.
export const assertMayDepend = async (
  write: Write,
  actor: MoveActor,
  card: { task: Task | null; assignee: number | null },
  dependsOn: ReadonlyArray<number>,
): Promise<void> => {
  if (actor.kind === 'owner') return;
  const { agentId } = actor;
  const { task, assignee } = card;
  if (task !== null) {
    const leads =
      assignee === null
        ? await createdBy(write, agentId, task)
        : (await reportsOf(write.userId, agentId)).has(assignee);
    if (!leads) {
      return refusal(write, task, `You cannot change the dependencies of card #${task.id}`);
    }
  }
  if (dependsOn.length === 0) return;
  const { ids } = await sightOf(write.userId, agentId);
  if (dependsOn.some((id) => !ids.has(id))) throw new BoardError('Card not found', 'notFound');
};
