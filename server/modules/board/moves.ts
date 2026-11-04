import type { BackbriefInput } from '../../../shared/validation/Backbrief';
import type {
  BlockedBy,
  Decision,
  DependencyGate,
  TaskStatus,
  TaskView,
} from '../../../shared/validation/Board';
import Session from '../../database/models/Session';
import TaskEvent from '../../database/models/TaskEvent';
import Task from '../../database/models/Task';
import TaskTodo from '../../database/models/TaskTodo';
import { delegatorReach } from '../org/reach';
import type { LeadStart } from '../planning/wake';
import { hubSettings } from '../settings/hubSettings';
import { acceptWithBrief, answerBrief, briefTarget, startLeader } from './backbrief';
import { lockSession, waitingCardOf } from './briefMode';
import { approvalSession, awaitsApproval, CHECKS_RUNNING, hasChecks, startRun } from './checks';
import { BoardError } from './errors';
import { assertMoveAllowed } from './permission';
import type { MoveActor } from './permission';
import {
  applySideEffects,
  assertDependenciesMet,
  assertVersion,
  awaitsBrief,
  defined,
  inBoardTransaction,
  lockTask,
  INTO_BLOCKED,
  setStatus,
  taskConflict,
} from './write';
import type { Answer, Write } from './write';
import { viewOfTask } from './views';
import { assertSees } from './visibility';

/*
 * The move engine: one status change of one card, by one actor. REST's POST /tasks/:id/move calls
 * it as the owner, and the hub tools (move_task, accept_task) call it as an agent with its session.
 *
 * In one transaction it locks the card, answers "not found" to an agent that does not see the card
 * (visibility.ts), refuses a stale `version` (409 with the current card;
 * `version` is optional so an agent, which reads the latest row inside the lock, may omit it),
 * asks assertMoveAllowed (permission.ts) whether the actor may make the move, refuses a move to the
 * status the card is in and any move into inProgress (an accept, an unblock, the owner's) while a
 * dependency is not at the gate
 * (hubSettings.taskDependencyGate), then moves the card, bumps its version, writes its history
 * line and applies the side effects (write.ts applySideEffects). Every card it changed is
 * published as a rowUpdated after the commit.
 *
 * Answering a wait: the owner moving a card out of blocked with `blockedBy: patrick` answers the
 * session that moved it into blocked (askerOf). That session, if it still exists and is the user's,
 * is woken with the owner's decision (or, on a move to another status, their reason) after the commit (sessions/boardWake.ts); if it also runs the
 * card's assignee agent and the card goes to inProgress, the card is handed back to it
 * (acceptedSessionId). The move to inProgress carries the owner's `decision` (approved, or rejected with
 * the note in `reason`), which is the history line ("Approved", "Rejected: <note>"); a decision on
 * any other move is refused. The dependency gate binds that move into inProgress like any other.
 *
 * Acceptance checks (checks.ts): an agent's move to done of a card with checks moves it to
 * needsReview and starts a run instead, whoever the agent is; the hub moves the card when the run
 * ends. The owner's approval of a card the hub blocked on them after a passing run (awaitsApproval)
 * moves it to done rather than inProgress, and answers the session that finished it.
 *
 * acceptTask is the one way an agent starts a queued card, carrying the worker's backbrief, which
 * may make the card wait, blocked, on the worker's leader (backbrief.ts). A lead's or the owner's
 * move of a card waiting so answers the backbrief: inProgress approves, cancelled cancels, anything
 * else sends the card back to queued. Accepting and an assignee's unblocking of its own blocked card record the acting
 * session on the card (acceptedSessionId); leaving inProgress clears it (write.ts setStatus). Two
 * sessions of one agent accepting at once queue on the card's row lock, and the second finds it
 * inProgress (or blocked on its leader) and is refused with 409. A session takes one wait at a time:
 * its accept is refused with 409 while a card it accepted waits on its leader (oneWaitAtATime).
 */

export interface MoveRequest {
  to: TaskStatus;
  version?: number | undefined;
  // required for blocked; the history line's note for any other move
  reason?: string | undefined;
  // for a move to blocked; defaults to 'lead'
  blockedBy?: BlockedBy | undefined;
  // the owner's answer to a blockedBy 'patrick' card: required on its move to inProgress, refused
  // on any other move; a rejection's note is `reason`
  decision?: Decision | undefined;
  // an agent's finishing move (inProgress to needsReview or done) of a card with no steps is
  // refused unless this says why the card needs none; it then is the history line. Ignored on a
  // card with steps and on any actor but an agent.
  noSteps?: string | undefined;
}

// The session that blocked the card on the owner and is still there to be answered, or null.
const askerOf = async (
  write: Write,
  task: Task,
  to: TaskStatus,
  decided: { decision: Decision | null; note: string | null },
): Promise<Answer | null> => {
  const blocking = await TaskEvent.findOne({
    attributes: ['actorSessionId', 'actorKind'],
    where: { taskId: task.id, userId: write.userId, ...INTO_BLOCKED },
    order: [['id', 'DESC']],
    transaction: write.transaction,
  });
  // the hub blocks a card on the owner only to approve a passing check run (checks.ts), and the
  // session that finished the card is the one answered
  const asking =
    blocking?.actorKind === 'hub'
      ? await approvalSession(write, task.id)
      : (blocking?.actorSessionId ?? null);
  if (asking === null) return null;
  const session = await Session.findOne({
    attributes: ['id', 'agentId'],
    where: { id: asking, userId: write.userId },
    transaction: write.transaction,
  });
  if (session === null) return null;
  return {
    sessionId: session.id,
    handedBack:
      to === 'inProgress' &&
      task.assignedAgentId !== null &&
      session.agentId === task.assignedAgentId,
    ...decided,
  };
};

// The history line of the owner's decision on a card waiting on them (checkedNote), which
// ownerDecision reads back.
const APPROVED_NOTE = 'Approved';
const REJECTED_PREFIX = 'Rejected: ';

// What the move's history line says, once the reason and the decision are in order: a blocked card
// needs a reason; a release of a card waiting on Patrick carries his decision (a rejection with its
// note as the reason), and nothing else carries one.
const checkedNote = (
  to: TaskStatus,
  reason: string,
  decision: Decision | undefined,
  answering: boolean,
): string | null => {
  if (to === 'blocked' && reason === '') {
    throw new BoardError('A blocked card needs a reason', 'invalid');
  }
  const releasing = answering && to === 'inProgress';
  if (releasing && decision === undefined) {
    throw new BoardError(
      'A card waiting on Patrick needs a decision: approved or rejected',
      'invalid',
    );
  }
  if (!releasing && decision !== undefined) {
    throw new BoardError(
      'A decision answers a card waiting on Patrick, and only on its move to inProgress',
      'invalid',
    );
  }
  if (decision === 'approved') return APPROVED_NOTE;
  if (decision === 'rejected') {
    if (reason === '') throw new BoardError('A rejection needs a note in reason', 'invalid');
    return `${REJECTED_PREFIX}${reason}`;
  }
  return reason === '' ? null : reason;
};

// An agent finishing a card with no steps says so on purpose or is refused. Answers the history
// line the stated reason becomes, or null when the rule does not apply or the card has steps.
const checkedNoSteps = async (
  write: Write,
  task: Task,
  move: { actor: MoveActor; to: TaskStatus; noSteps: string | undefined },
): Promise<string | null> => {
  const { actor, to, noSteps } = move;
  if (actor.kind !== 'agent' || task.status !== 'inProgress') return null;
  if (to !== 'needsReview' && to !== 'done') return null;
  const steps = await TaskTodo.count({
    where: { taskId: task.id },
    transaction: write.transaction,
  });
  if (steps > 0) return null;
  const reason = noSteps?.trim() ?? '';
  if (reason === '') {
    throw await taskConflict(
      write,
      task,
      'This card has no steps. Add them with update_task addSteps, or pass noSteps with a reason if the card truly needs none',
    );
  }
  return reason;
};

// An agent's done on a card with acceptance checks starts a run instead (checks.ts); true when it
// did.
const startedChecks = async (
  write: Write,
  actor: MoveActor,
  task: Task,
  move: { to: TaskStatus; note: string | null },
): Promise<boolean> => {
  if (actor.kind !== 'agent' || move.to !== 'done' || !(await hasChecks(write, task.id))) {
    return false;
  }
  const { note } = move;
  await startRun(write, actor, task, note === null ? CHECKS_RUNNING : `${CHECKS_RUNNING}. ${note}`);
  return true;
};

// A lead's or the owner's move of a card waiting on their answer to its worker's backbrief answers
// it (backbrief.ts): an approval into inProgress, under the dependency gate, a cancel, or a rejection
// to queued. True when it did.
const answeredBrief = async (
  write: Write,
  actor: MoveActor,
  task: Task,
  move: { to: TaskStatus; reason: string; decision: Decision | undefined; gate: DependencyGate },
): Promise<boolean> => {
  if (!awaitsBrief(task)) return false;
  const to = briefTarget(move.to, move.decision);
  if (to === 'inProgress') await assertDependenciesMet(write, task, move.gate);
  await answerBrief(write, actor, task, { to, reason: move.reason });
  return true;
};

// Where the move goes: where it asked, except that the owner approving a passing check run moves
// the card to done, not back to work (checks.ts awaitsApproval).
const targetOf = async (
  write: Write,
  task: Task,
  move: { actor: MoveActor; to: TaskStatus; decision: Decision | undefined; answering: boolean },
): Promise<TaskStatus> => {
  const { actor, to, decision, answering } = move;
  if (actor.kind !== 'owner' || !answering || decision !== 'approved') return to;
  return (await awaitsApproval(write, task)) ? 'done' : to;
};

export const moveTask = async (
  userId: number,
  actor: MoveActor,
  taskId: number,
  request: MoveRequest,
): Promise<TaskView> => {
  const { taskDependencyGate: gate } = await hubSettings();
  return inBoardTransaction(userId, async (write) => {
    const task = await lockTask(write, taskId);
    if (actor.kind === 'agent') await assertSees(userId, actor.agentId, taskId);
    await assertVersion(write, task, request.version);
    await assertMoveAllowed(write, actor, task, { to: request.to, via: 'move' });
    const from = task.status;
    if (request.to === from) {
      throw await taskConflict(write, task, `The card is already ${from}`);
    }
    const reason = request.reason?.trim() ?? '';
    const answering = from === 'blocked' && task.blockedBy === 'patrick';
    const { decision } = request;
    const noStepsNote = await checkedNoSteps(write, task, {
      actor,
      to: request.to,
      noSteps: request.noSteps,
    });
    const note = noStepsNote ?? checkedNote(request.to, reason, decision, answering);
    if (
      (await answeredBrief(write, actor, task, { to: request.to, reason, decision, gate })) ||
      (await startedChecks(write, actor, task, { to: request.to, note }))
    ) {
      await applySideEffects(write, task, from, gate);
      return viewOfTask(userId, task, write.transaction);
    }
    const to = await targetOf(write, task, { actor, to: request.to, decision, answering });
    if (to === 'inProgress') await assertDependenciesMet(write, task, gate);
    const answered =
      actor.kind === 'owner' && answering
        ? await askerOf(write, task, to, {
            decision: decision ?? null,
            note: decision === 'rejected' ? reason : null,
          })
        : null;
    const acceptedByAgent =
      actor.kind === 'agent' && task.assignedAgentId === actor.agentId
        ? actor.sessionId
        : undefined;
    const accepting =
      acceptedByAgent ?? (answered?.handedBack === true ? answered.sessionId : undefined);
    await setStatus(write, task, {
      to,
      actor,
      note,
      ...defined({
        blockedBy: request.blockedBy,
        acceptedSessionId: accepting,
        answers: answered ?? undefined,
      }),
    });
    await applySideEffects(write, task, from, gate);
    return viewOfTask(userId, task, write.transaction);
  });
};

/*
 * The accepting session's row is locked (after the card, as every backbrief write locks it:
 * briefMode.ts settleBriefMode), so two accepts of one session queue on it and the second sees the
 * first's wait; then the accept is refused, naming the card that waits, while one does.
 */
const oneWaitAtATime = async (write: Write, task: Task, sessionId: string): Promise<void> => {
  await lockSession(write, sessionId);
  const waiting = await waitingCardOf(write, sessionId);
  if (waiting === null) return;
  throw await taskConflict(
    write,
    task,
    `Your backbrief for card #${waiting.id} "${waiting.title}" still waits on your leader's answer: a session takes one card's wait at a time, so accept card #${task.id} once that one is answered`,
  );
};

/*
 * accept_task: the assigned agent's session starts a queued card with its backbrief, under the
 * accept rules (permission.ts) and the dependency gate. The backbrief decides whether the card goes
 * to inProgress or waits, blocked, on the worker's leader (backbrief.ts acceptWithBrief); a lead with
 * no session to wake is started one once the write is told. `committed` runs once the accept has
 * committed and before its change is told to the watchers (write.ts inBoardTransaction).
 */
export const acceptTask = async (
  userId: number,
  actor: Extract<MoveActor, { kind: 'agent' }>,
  taskId: number,
  {
    brief,
    committed,
  }: { brief: BackbriefInput; committed?: (accepted: TaskView) => Promise<void> },
): Promise<TaskView> => {
  const { taskDependencyGate: gate } = await hubSettings();
  const after: { start: LeadStart | null } = { start: null };
  const accepted = await inBoardTransaction(
    userId,
    async (write) => {
      const task = await lockTask(write, taskId);
      await assertSees(userId, actor.agentId, taskId);
      await assertMoveAllowed(write, actor, task, { to: 'inProgress', via: 'accept' });
      await oneWaitAtATime(write, task, actor.sessionId);
      await assertDependenciesMet(write, task, gate);
      const from = task.status;
      after.start = await acceptWithBrief(write, actor, task, brief);
      await applySideEffects(write, task, from, gate);
      return viewOfTask(userId, task, write.transaction);
    },
    committed,
  );
  if (after.start !== null) await startLeader(after.start);
  return accepted;
};

export const UNFINISHED_REASON = 'ended without setting a status';

/*
 * The end-of-task gate's move (sessions/boardWake.ts): the hub blocks a card its session ended
 * twice without setting a status on, blockedBy lead. Nothing happens, and null is answered, when
 * the card has meanwhile left inProgress or is held by another session: whoever moved it decided.
 */
export const blockUnfinished = async (
  userId: number,
  taskId: number,
  sessionId: string,
): Promise<TaskView | null> => {
  const { taskDependencyGate: gate } = await hubSettings();
  return inBoardTransaction(userId, async (write) => {
    const task = await lockTask(write, taskId);
    if (task.status !== 'inProgress' || task.acceptedSessionId !== sessionId) return null;
    await setStatus(write, task, {
      to: 'blocked',
      actor: { kind: 'hub' },
      note: UNFINISHED_REASON,
      blockedBy: 'lead',
    });
    await applySideEffects(write, task, 'inProgress', gate);
    return viewOfTask(userId, task, write.transaction);
  });
};

/*
 * A card the hub files for the owner to decide (the planning module's intent approvals): created
 * by the asking agent's session and moved by it straight into blocked, blockedBy patrick, inside the
 * caller's write, so it is the owner's to answer like any card waiting on them (GET /board/waiting,
 * the Inbox) and the answer wakes that session (askerOf, sessions/boardWake.ts). No agent rule
 * applies: the move is the hub's own on the agent's behalf, which is why it lives here and not
 * behind move_task.
 */
export const fileForOwner = async (
  write: Write,
  actor: Extract<MoveActor, { kind: 'agent' }>,
  task: Task,
  reason: string,
): Promise<void> => {
  const { taskDependencyGate: gate } = await hubSettings();
  const from = task.status;
  await setStatus(write, task, { to: 'blocked', actor, note: reason, blockedBy: 'patrick' });
  await applySideEffects(write, task, from, gate);
};

export type OwnerAnswer =
  | { state: 'waiting' }
  | { state: 'decided'; decision: Decision; note: string | null }
  // the card is gone, or the owner moved it on without a decision (to cancelled, say), with their
  // reason when they gave one
  | { state: 'withdrawn'; note: string | null };

/*
 * How the owner answered a card filed with fileForOwner, read from the card and its history: still
 * blocked is waiting; their move to inProgress carries the decision (its history line, checkedNote);
 * any other move out of blocked withdrew the question.
 */
export const ownerDecision = async (write: Write, taskId: number): Promise<OwnerAnswer> => {
  const task = await Task.findOne({
    attributes: ['status', 'blockedBy'],
    where: { id: taskId, userId: write.userId },
    transaction: write.transaction,
  });
  if (task === null) return { state: 'withdrawn', note: null };
  if (task.status === 'blocked' && task.blockedBy === 'patrick') return { state: 'waiting' };
  const left = await TaskEvent.findOne({
    where: { taskId, userId: write.userId, fromStatus: 'blocked' },
    order: [['id', 'DESC']],
    transaction: write.transaction,
  });
  if (left?.actorKind === 'owner' && left.toStatus === 'inProgress') {
    if (left.note === APPROVED_NOTE) return { state: 'decided', decision: 'approved', note: null };
    if (left.note?.startsWith(REJECTED_PREFIX) === true) {
      return {
        state: 'decided',
        decision: 'rejected',
        note: left.note.slice(REJECTED_PREFIX.length),
      };
    }
  }
  return { state: 'withdrawn', note: left?.note ?? null };
};

// Moves a card the planning module filed to done or cancelled once its decision is taken in, as the
// hub, unless it is done or cancelled already. Inside the caller's write; the card is locked first.
// Answers the status the card has afterwards (null when it is gone).
export const closeFiled = async (
  write: Write,
  taskId: number,
  note: string,
  to: 'done' | 'cancelled',
): Promise<TaskStatus | null> => {
  const task = await Task.findOne({
    where: { id: taskId, userId: write.userId },
    transaction: write.transaction,
    lock: write.transaction.LOCK.UPDATE,
  });
  if (task === null) return null;
  if (task.status === 'done' || task.status === 'cancelled') return task.status;
  const { taskDependencyGate: gate } = await hubSettings();
  const from = task.status;
  await setStatus(write, task, { to, actor: { kind: 'hub' }, note });
  await applySideEffects(write, task, from, gate);
  return task.status;
};

/*
 * A card the hub files for an agent's lead to confirm (the planning module's overlap calls): the
 * card is assigned to the asking agent, so the agents whose seats delegate to it are its leads and
 * may move it (permission.ts), and the hub, not the agent, moves it into blocked, blockedBy lead,
 * inside the caller's write, so the agent cannot release it as its own block. The asking session
 * watches the card (watches.ts watchInWrite), so a lead's move wakes it.
 */
export const fileForLead = async (
  write: Write,
  actor: Extract<MoveActor, { kind: 'agent' }>,
  task: Task,
  reason: string,
): Promise<void> => {
  const { taskDependencyGate: gate } = await hubSettings();
  const from = task.status;
  await task.update(
    { assignedAgentId: actor.agentId, version: task.version + 1 },
    { transaction: write.transaction },
  );
  await setStatus(write, task, {
    to: 'blocked',
    actor: { kind: 'hub' },
    note: reason,
    blockedBy: 'lead',
  });
  await applySideEffects(write, task, from, gate);
};

/*
 * How a card filed with fileForLead was answered, read from the card and its history: still blocked
 * is waiting; moved to inProgress by the owner or by one of the asking agent's leads (an agent whose
 * seat delegates to its seat, org/reach.ts delegatorReach) is a confirmation; any other move out of
 * blocked by them is a rejection, its history line the note. A move by anyone else (the asking agent
 * itself, or an agent moving it with a grant on blocked) confirms nothing and withdraws the question.
 */
export const leadDecision = async (
  write: Write,
  taskId: number,
  askingAgentId: number,
): Promise<OwnerAnswer> => {
  const task = await Task.findOne({
    attributes: ['status'],
    where: { id: taskId, userId: write.userId },
    transaction: write.transaction,
  });
  if (task === null) return { state: 'withdrawn', note: null };
  if (task.status === 'blocked') return { state: 'waiting' };
  const left = await TaskEvent.findOne({
    where: { taskId, userId: write.userId, fromStatus: 'blocked' },
    order: [['id', 'DESC']],
    transaction: write.transaction,
  });
  const leads = (await delegatorReach(write.userId, askingAgentId)).targets.map(
    (target) => target.agentId,
  );
  const byLeader =
    left?.actorKind === 'owner' ||
    (left?.actorKind === 'agent' &&
      left.actorAgentId !== null &&
      left.actorAgentId !== askingAgentId &&
      leads.includes(left.actorAgentId));
  if (left === null || !byLeader) {
    return {
      state: 'withdrawn',
      note: 'Only your lead or the owner confirms; the card was moved by someone else',
    };
  }
  return left.toStatus === 'inProgress'
    ? { state: 'decided', decision: 'approved', note: null }
    : { state: 'decided', decision: 'rejected', note: left.note };
};
