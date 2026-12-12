import { Op } from 'sequelize';
import Agent from '../../database/models/Agent';
import BoardGrant from '../../database/models/BoardGrant';
import TaskEvent from '../../database/models/TaskEvent';
import type { TaskStatus } from '../../../shared/validation/Board';
import type Task from '../../database/models/Task';
import { delegateReach } from '../org/reach';
import { BoardError } from './errors';
import { failLimitOf, reachedFailLimit } from './failLimit';
import { sightOf } from './visibility';
import { taskConflict } from './write';
import type { Write } from './write';

/*
 * Who may make a move, and who may edit a card. The one place the answer is decided, so the hub
 * tools and the REST route ask the same functions. Both run inside the board's write transaction,
 * on the locked card, so the answer is about the card as it is when the write happens.
 *
 * The owner may make any move. An agent may make one when one of these holds:
 *  - accept: via 'accept' (accept_task), the card is queued and assigned to the agent;
 *  - assignee: the card is the agent's own, and goes inProgress to needsReview, blocked or done, or
 *    blocked to inProgress when the agent was the one who blocked it;
 *  - lead: the card's assignee is in the agent's delegate reach (org/reach.ts), and the move is any
 *    pair of statuses but queued to inProgress;
 *  - grant: the agent holds a boardGrants row on the card's current status, and the move is out of
 *    it to any status but inProgress from queued.
 * A card blocked with blockedBy patrick waits on the owner: no agent rule moves it out of blocked,
 * the assignee's own unblock and a lead's move included.
 * An agent's move to done starts from inProgress, needsReview or inReview, or, for a lead, from
 * blocked when the card is blocked on its lead (a leader accepting or fixing a card its verifiers
 * failed, board/verify.ts); done is finished work, and dropping a card is cancelled.
 * A card that failed verification its project's verifyFailLimit times (none: no limit) is not sent back: no agent moves it from
 * blocked to queued or inProgress. Its leader fixes it and moves it to done, or escalates it
 * (verify.ts escalateTask).
 * Starting a queued card is accept_task alone, for every agent, so no lead or grant starts work on
 * another agent's behalf. A refused move answers 409 with the card as it is. Whatever these rules
 * allow, a card of a plan awaiting the owner's approval, or rejected by them, moves into no working
 * status, the owner's move included (write.ts setStatus, planApproval.ts).
 *
 * Editing a card's fields, checklist and dependencies (assertMayEdit) is the card's assignee, its
 * lead, the agent that created it, an agent holding a grant on its current status, or a board admin. Seeing a card
 * (visibility.ts) is wider than either: a dependency of your card is visible and not yours to edit.
 *
 * The card's assignee and dependencies decide who may move it and when, so an agent changes them
 * only as a lead (assertMayAssign, assertMayDepend, "Assignee and dependencies" of the contract),
 * or as a board admin.
 *
 * A board admin is an agent the owner switched on (agents.boardAdmin; only the owner sets it). It
 * assigns any card to any agent or to none, edits any card and its dependencies (naming only cards
 * it sees, and it sees every card, visibility.ts). That is all it is: it is not a grant and gives no
 * move power, so assertMoveAllowed treats it as any agent. Accepting stays the assignee's, a card
 * blocked on Patrick still leaves blocked only by the owner, and the plan-approval holds
 * (write.ts setStatus, tasks.ts assertNotHeld) apply to it as to every agent; a board admin that
 * wants a card started assigns it to the agent that will accept it.
 */

export type MoveActor = { kind: 'owner' } | { kind: 'agent'; agentId: number; sessionId: string };

export type MoveVia = 'move' | 'accept';

// The assignee's moves out of inProgress.
const FINISHING: ReadonlyArray<TaskStatus> = ['needsReview', 'blocked', 'done'];

// Where an agent's move to done may start: finished work. Dropping work is cancelled.
const DONE_FROM: ReadonlyArray<TaskStatus> = ['inProgress', 'needsReview', 'inReview'];

const isLead = async (userId: number, agentId: number, task: Task): Promise<boolean> => {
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
    where: { taskId: task.id, userId: write.userId, toStatus: 'blocked' },
    order: [
      ['at', 'DESC'],
      ['id', 'DESC'],
    ],
    transaction: write.transaction,
  });
  return latest?.actorKind === 'agent' && latest.actorAgentId === agentId;
};

// Whether the owner made the agent a board admin.
const isBoardAdmin = async (write: Write, agentId: number): Promise<boolean> =>
  (await Agent.count({
    where: { id: agentId, userId: write.userId, boardAdmin: true },
    transaction: write.transaction,
  })) > 0;

const refusal = async (write: Write, task: Task, message: string): Promise<never> => {
  throw await taskConflict(write, task, message);
};

// Whether an agent may move the card to done from where it is: finished work, or, for a lead, a card
// blocked on its lead (a leader accepting or fixing a card its verifiers failed).
const mayFinishFrom = (task: Task, leadsIt: boolean): boolean =>
  DONE_FROM.includes(task.status) ||
  (task.status === 'blocked' && task.blockedBy === 'lead' && leadsIt);

// A card past its project's verification limit going from blocked back to the worker (verify.ts).
const sentBackAfterLimit = async (write: Write, task: Task, to: TaskStatus): Promise<boolean> =>
  task.status === 'blocked' &&
  (to === 'queued' || to === 'inProgress') &&
  reachedFailLimit(
    task.failedVerifications,
    await failLimitOf(write.userId, task.projectId, write.transaction),
  );

// Why the agent may not accept the card, or null when it may: it must be the card's assignee and
// the card queued.
const acceptRefusal = (task: Task, agentId: number): string | null => {
  const label = `card #${task.id}`;
  if (task.assignedAgentId !== agentId) {
    return `Only the agent ${label} is assigned to can accept it`;
  }
  if (task.status === 'queued') return null;
  return task.status === 'inProgress'
    ? `${label} is already accepted`
    : `${label} is ${task.status}; only a queued card can be accepted`;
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
    const refused = acceptRefusal(task, agentId);
    return refused === null ? undefined : refusal(write, task, refused);
  }
  const leadsIt = await isLead(write.userId, agentId, task);
  if (to === 'done' && !mayFinishFrom(task, leadsIt)) {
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
  if (from === 'blocked' && task.blockedBy === 'patrick') {
    return refusal(
      write,
      task,
      `${label} waits on the owner; only the owner moves it out of blocked`,
    );
  }
  if (await sentBackAfterLimit(write, task, to)) {
    return refusal(
      write,
      task,
      `${label} failed verification ${task.failedVerifications} times, so it is not sent back to the worker: move it to done, or escalate it (move_task with escalate)`,
    );
  }
  if (task.assignedAgentId === agentId) {
    if (from === 'inProgress' && FINISHING.includes(to)) return;
    if (from === 'blocked' && to === 'inProgress' && (await blockedItself(write, agentId, task))) {
      return;
    }
  }
  if (leadsIt) return;
  if (await holdsGrant(write, agentId, from)) return;
  return refusal(write, task, `You cannot move ${label} from ${from} to ${to}`);
};

// A leader's own act on a card (an escalation, verify.ts): the agent must lead its assignee.
export const assertLeads = async (write: Write, agentId: number, task: Task): Promise<void> => {
  if (await isLead(write.userId, agentId, task)) return;
  return refusal(
    write,
    task,
    `Only a lead of the agent card #${task.id} is assigned to can do this`,
  );
};

// Whether an agent that sees the card may change it: its assignee, its lead, its creator, a holder
// of a grant on its current status, or a board admin.
export const assertMayEdit = async (write: Write, actor: MoveActor, task: Task): Promise<void> => {
  if (actor.kind === 'owner') return;
  const { agentId } = actor;
  if (task.assignedAgentId === agentId) return;
  if (await isLead(write.userId, agentId, task)) return;
  if (await holdsGrant(write, agentId, task.status)) return;
  if (await createdBy(write, agentId, task)) return;
  if (await isBoardAdmin(write, agentId)) return;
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
// card): the owner may, and a board admin; an agent only when its delegate reach covers both. `task` is the locked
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
  if (await isBoardAdmin(write, actor.agentId)) return;
  const reports = await reportsOf(write.userId, actor.agentId);
  const covered =
    (current === null || reports.has(current)) && (next === null || reports.has(next));
  if (covered) return;
  const message = 'Only a lead assigns a card, and only to an agent it leads';
  if (task === null) throw new BoardError(message, 'invalid');
  return refusal(write, task, message);
};

// New dependencies for a card: the owner may, and a board admin. An agent only as the card's lead
// (its delegate reach covers the assignee) or as the creator of the still-unassigned card, and only naming cards it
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
  if (task !== null && !(await isBoardAdmin(write, agentId))) {
    const leads =
      assignee === null
        ? await createdBy(write, agentId, task)
        : (await reportsOf(write.userId, agentId)).has(assignee);
    if (!leads) {
      return refusal(write, task, `You cannot change the dependencies of card #${task.id}`);
    }
  }
  if (dependsOn.length === 0) return;
  const { ids } = await sightOf(write.userId, agentId, actor.sessionId);
  if (dependsOn.some((id) => !ids.has(id))) throw new BoardError('Card not found', 'notFound');
};
