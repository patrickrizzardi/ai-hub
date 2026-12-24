import { NO_VERIFY_LENS } from '../../../shared/validation/Board';
import type {
  BlockedBy,
  Claim,
  Decision,
  TaskStatus,
  TaskView,
} from '../../../shared/validation/Board';
import Session from '../../database/models/Session';
import TaskEvent from '../../database/models/TaskEvent';
import Task from '../../database/models/Task';
import TaskTodo from '../../database/models/TaskTodo';
import { hubSettings } from '../settings/hubSettings';
import { BoardError } from './errors';
import { openStepsOf } from './openSteps';
import { assertMoveAllowed } from './permission';
import { spikeOf } from './spike';
import type { MoveActor, MoveVia } from './permission';
import {
  applySideEffects,
  assertVersion,
  defined,
  inBoardTransaction,
  lockTask,
  setStatus,
  taskConflict,
  unmetDependencies,
} from './write';
import type { Answer, Write } from './write';
import { startRound, verifiersForFinish } from './verify';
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
 * Every move into a working status is refused for a card of a plan that is held (write.ts
 * setStatus, planApproval.ts).
 *
 * Answering a wait: the owner moving a card out of blocked with `blockedBy: patrick` answers the
 * session that moved it into blocked (askerOf). That session, if it still exists and is the user's,
 * is woken with the owner's decision (or, on a move to another status, their reason) after the commit (sessions/boardWake.ts); if it also runs the
 * card's assignee agent and the card goes to inProgress, the card is handed back to it
 * (acceptedSessionId). The move to inProgress carries the owner's `decision` (approved, or rejected with
 * the note in `reason`), which is the history line ("Approved", "Rejected: <note>"); a decision on
 * any other move is refused. The dependency gate binds that move into inProgress like any other.
 *
 * acceptTask is the one way an agent starts a queued card. Accepting and an assignee's unblocking
 * of its own blocked card record the acting session on the card (acceptedSessionId); leaving
 * inProgress clears it (write.ts setStatus). Two sessions of one agent accepting at once queue on
 * the card's row lock, and the second finds it inProgress and is refused with 409.
 *
 * An agent finishing a card that has an exit test (inProgress to needsReview or done) passes claims,
 * one { criterion, evidence } per done criterion, or is refused with 409 (checkedClaims); they are
 * kept on the card (tasks.claims, migration 81) for the board and its verifiers. A lead moving a
 * needsReview card on, and the owner, pass none.
 *
 * Such a finish of a card with verifiers (verify.ts verifiersForFinish: lenses on the card and
 * allowed agents carrying them) lands in needsReview whatever status it asked for, its history line
 * gaining the verifiers' names, and starts a round of verifier sessions (verify.ts startRound),
 * launched after the commit. The accept of a spike sets its time box deadline (tasks.timeBoxAt),
 * which board/triggers.ts turns into a wake of the accepting session.
 */

export interface SkippedStep {
  stepId: number;
  reason: string;
}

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
  // an agent's finishing move (inProgress to needsReview or done) of a card with unticked steps is
  // refused unless each one is ticked or named here with a reason; each reason goes into the history
  // line and the step stays unticked. Ignored on any actor but an agent.
  skippedSteps?: Array<SkippedStep> | undefined;
  // an agent's finishing move (inProgress to needsReview or done) of a card with an exit test is
  // refused unless this holds at least one claim; the claims are then kept on the card. Ignored on
  // a card with no exit test and on any actor but an agent.
  claims?: Array<Claim> | undefined;
}

// The session that blocked the card on the owner and is still there to be answered, or null.
const askerOf = async (
  write: Write,
  task: Task,
  to: TaskStatus,
  decided: Omit<Answer, 'sessionId' | 'handedBack'>,
): Promise<Answer | null> => {
  const blocking = await TaskEvent.findOne({
    attributes: ['actorSessionId'],
    where: { taskId: task.id, userId: write.userId, toStatus: 'blocked' },
    order: [['id', 'DESC']],
    transaction: write.transaction,
  });
  if (blocking?.actorSessionId === null || blocking?.actorSessionId === undefined) return null;
  const session = await Session.findOne({
    attributes: ['id', 'agentId'],
    where: { id: blocking.actorSessionId, userId: write.userId },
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

// The owner answering a card waiting on them: the session to answer (askerOf), or null for any
// other move.
const ownerAnswer = async (
  write: Write,
  task: Task,
  actor: MoveActor,
  move: { to: TaskStatus; decision: Decision | undefined; reason: string },
): Promise<Answer | null> => {
  if (actor.kind !== 'owner' || task.status !== 'blocked' || task.blockedBy !== 'patrick') {
    return null;
  }
  const { to, decision, reason } = move;
  return askerOf(write, task, to, {
    decision: decision ?? null,
    note: decision === 'rejected' ? reason : null,
  });
};

// The history line of the owner's decision on a card waiting on them (checkedNote), which
// ownerDecision and the Usage page's Waiting tab (usageStats/waiting.ts) read back.
export const APPROVED_NOTE = 'Approved';
export const REJECTED_PREFIX = 'Rejected: ';

// What the move's history line says, once the reason and the decision are in order: a blocked card
// needs a reason; a release of a card waiting on Patrick carries his decision (a rejection with its
// note as the reason), and nothing else carries one.
const joinedNote = (first: string | null, second: string | null): string | null =>
  first === null || second === null ? (first ?? second) : `${first}\n${second}`;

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
      'A card waiting on the owner needs a decision: approved or rejected',
      'invalid',
    );
  }
  if (!releasing && decision !== undefined) {
    throw new BoardError(
      'A decision answers a card waiting on the owner, and only on its move to inProgress',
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
      'This card has no steps. Add the pieces of work to do with update_task addSteps (steps are actions to do and tick as each is done; decisions, logs and findings go in the card notes), or pass noSteps with a reason if the card truly needs none',
    );
  }
  return reason;
};

const stepLine = ({ stepId, text }: { stepId: number; text: string }): string =>
  `stepId ${stepId}: ${text}`;

// An agent finishing a card with unticked steps ticks each (update_task tickSteps) or skips it with
// a reason (move_task skippedSteps), or is refused. Answers the history lines for the skips, or null
// when the rule does not apply or nothing was skipped. A skip names an unticked step of this card
// and carries a reason; any other is refused saying which. The skipped step stays unticked.
const checkedOpenSteps = async (
  write: Write,
  task: Task,
  move: { actor: MoveActor; to: TaskStatus; skippedSteps: Array<SkippedStep> | undefined },
): Promise<string | null> => {
  const { actor, to, skippedSteps = [] } = move;
  if (actor.kind !== 'agent' || task.status !== 'inProgress') return null;
  if (to !== 'needsReview' && to !== 'done') return null;
  const open = await openStepsOf(task.id, write.transaction);
  const skipped = new Map<number, string>();
  for (const { stepId, reason } of skippedSteps) {
    const step = open.find((candidate) => candidate.stepId === stepId);
    if (step === undefined) {
      const onCard = await TaskTodo.count({
        where: { id: stepId, taskId: task.id },
        transaction: write.transaction,
      });
      throw await taskConflict(
        write,
        task,
        onCard === 0
          ? `skippedSteps names stepId ${stepId}, which is not a step of this card`
          : `skippedSteps names stepId ${stepId}, which is already ticked`,
      );
    }
    const trimmed = reason.trim();
    if (trimmed === '') {
      throw await taskConflict(
        write,
        task,
        `skippedSteps gives no reason for stepId ${stepId} "${step.text}": each skipped step needs one`,
      );
    }
    skipped.set(stepId, trimmed);
  }
  const unaddressed = open.filter((step) => !skipped.has(step.stepId));
  if (unaddressed.length > 0) {
    throw await taskConflict(
      write,
      task,
      `This card has unticked steps:\n${unaddressed.map(stepLine).join('\n')}\nTick each one you finished with update_task tickSteps, or pass skippedSteps with a stepId and a reason for each you will not do. A step is an action to do; if one of these is a decision or a finding, it belongs in the card notes, so skip it with that as the reason`,
    );
  }
  if (skipped.size === 0) return null;
  return open
    .map((step) => `Skipped step #${step.stepId} "${step.text}": ${skipped.get(step.stepId)}`)
    .join('\n');
};

// An agent finishing a card that has an exit test names, for each done criterion, where its proof
// lives, or is refused. Answers the claims to keep, or undefined when the rule does not apply (not
// an agent, not a finishing move out of inProgress, or a card with no exit test). A lead moving a
// needsReview card on to done is not finishing it: the worker's claims are already on the card.
const checkedClaims = async (
  write: Write,
  task: Task,
  move: { actor: MoveActor; to: TaskStatus; claims: Array<Claim> | undefined },
): Promise<Array<Claim> | undefined> => {
  const { actor, to, claims } = move;
  if (actor.kind !== 'agent' || task.status !== 'inProgress') return undefined;
  if (to !== 'needsReview' && to !== 'done') return undefined;
  if ((task.exitTest?.trim() ?? '') === '') return undefined;
  if (claims === undefined || claims.length === 0) {
    throw await taskConflict(
      write,
      task,
      'This card has an exit test, so finishing it needs claims: one { criterion, evidence } for each done criterion, the evidence being where the proof lives (a test name, a file:line, a command and its output, a log path)',
    );
  }
  return claims;
};

const FINISHED_UNVERIFIED_NOTE = 'Verify lens none: no verifier round, so the finish lands on done';

const finishesUnverified = (task: Task, actor: MoveActor, to: TaskStatus): boolean =>
  actor.kind === 'agent' &&
  task.status === 'inProgress' &&
  to === 'needsReview' &&
  task.verifyLenses.length === 1 &&
  task.verifyLenses[0] === NO_VERIFY_LENS;

/*
 * Where a finish lands and its history line once the card's verifiers are counted in (verify.ts),
 * and the verifier round to start once the move is written; the move as asked, starting nothing,
 * when the card has none or the move is no agent's finish with claims.
 */
const withVerifiers = async (
  write: Write,
  task: Task,
  actor: MoveActor,
  asked: { to: TaskStatus; note: string | null; claims: Array<Claim> | undefined },
): Promise<{ to: TaskStatus; note: string | null; startRound: () => Promise<void> }> => {
  const { claims } = asked;
  if (finishesUnverified(task, actor, asked.to)) {
    return {
      to: 'done',
      note: joinedNote(asked.note, FINISHED_UNVERIFIED_NOTE),
      startRound: async () => Promise.resolve(),
    };
  }
  const verifying = actor.kind === 'agent' ? await verifiersForFinish(write, task, claims) : null;
  if (verifying === null || claims === undefined || actor.kind !== 'agent') {
    return { to: asked.to, note: asked.note, startRound: async () => Promise.resolve() };
  }
  return {
    to: 'needsReview',
    note: asked.note === null ? verifying.note : `${asked.note}\n${verifying.note}`,
    startRound: async () =>
      startRound(write, task, {
        verifiers: verifying.verifiers,
        claims,
        workerSessionId: actor.sessionId,
      }),
  };
};

/*
 * Finishes an inProgress card whose work already ran, as the plan commit files it (planning/rapid.ts
 * ranBefore): the same finish an agent's move_task makes, by the same code (the claims rule, the
 * verifiers, the dependency side effects), except that the history line is stamped `at` and the
 * actor is the agent that did the work, in the session that did it. Lands on done, or on needsReview
 * with a verifier round started (launched after the write commits) when the card's lenses apply.
 */
export const finishRecorded = async (
  write: Write,
  task: Task,
  finish: {
    actor: Extract<MoveActor, { kind: 'agent' }>;
    at: Date;
    note: string;
    claims: Array<Claim> | undefined;
  },
): Promise<void> => {
  const { actor, at, note } = finish;
  const { taskDependencyGate: gate } = await hubSettings();
  const claims = await checkedClaims(write, task, { actor, to: 'done', claims: finish.claims });
  const landing = await withVerifiers(write, task, actor, { to: 'done', note, claims });
  await setStatus(write, task, {
    to: landing.to,
    actor,
    note: landing.note,
    at,
    ...defined({ claims }),
  });
  await landing.startRound();
  await applySideEffects(write, task, 'inProgress', gate);
};

// Accepting a spike starts its time box: tasks.timeBoxAt, which board/triggers.ts turns into a
// wake of the accepting session when it comes.
const startTimeBox = async (write: Write, task: Task, via: MoveVia): Promise<void> => {
  const minutes = via === 'accept' ? spikeOf(task.notes)?.timeBoxMinutes : null;
  if (minutes === undefined || minutes === null) return;
  await task.update(
    { timeBoxAt: new Date(Date.now() + minutes * 60_000) },
    { transaction: write.transaction },
  );
};

const performMove = async (
  userId: number,
  actor: MoveActor,
  taskId: number,
  request: MoveRequest & {
    via: MoveVia;
    committed?: ((moved: TaskView) => Promise<void>) | undefined;
    // the owner's answer given in chat (answerInChat): refused unless the card still waits on the
    // owner, and the asking session is not woken
    inChat?: true;
  },
): Promise<TaskView> => {
  const { taskDependencyGate: gate } = await hubSettings();
  return inBoardTransaction(
    userId,
    async (write) => {
      const task = await lockTask(write, taskId);
      if (request.inChat === true && (task.status !== 'blocked' || task.blockedBy !== 'patrick')) {
        throw await taskConflict(write, task, 'The card no longer waits on the owner');
      }
      if (actor.kind === 'agent') await assertSees(userId, actor.agentId, taskId, actor.sessionId);
      await assertVersion(write, task, request.version);
      await assertMoveAllowed(write, actor, task, { to: request.to, via: request.via });
      const from = task.status;
      if (request.to === from) {
        throw await taskConflict(write, task, `The card is already ${from}`);
      }
      const reason = request.reason?.trim() ?? '';
      const answering = from === 'blocked' && task.blockedBy === 'patrick';
      const { decision } = request;
      const answered =
        request.inChat === true
          ? null
          : await ownerAnswer(write, task, actor, { to: request.to, decision, reason });
      const noStepsNote = await checkedNoSteps(write, task, {
        actor,
        to: request.to,
        noSteps: request.noSteps,
      });
      const skippedNote = await checkedOpenSteps(write, task, {
        actor,
        to: request.to,
        skippedSteps: request.skippedSteps,
      });
      const claims = await checkedClaims(write, task, {
        actor,
        to: request.to,
        claims: request.claims,
      });
      const finish = await withVerifiers(write, task, actor, {
        to: request.to,
        note: joinedNote(
          noStepsNote ?? checkedNote(request.to, reason, decision, answering),
          skippedNote,
        ),
        claims,
      });
      if (request.to === 'inProgress') {
        const unmet = await unmetDependencies(write, task.id, gate);
        if (unmet.length > 0) {
          throw await taskConflict(
            write,
            task,
            `Waiting on ${unmet.map((id) => `#${id}`).join(', ')}, not yet at ${gate}`,
          );
        }
      }
      const acceptedByAgent =
        actor.kind === 'agent' && task.assignedAgentId === actor.agentId
          ? actor.sessionId
          : undefined;
      const accepting =
        acceptedByAgent ?? (answered?.handedBack === true ? answered.sessionId : undefined);
      await startTimeBox(write, task, request.via);
      await setStatus(write, task, {
        to: finish.to,
        actor,
        note: finish.note,
        ...defined({
          blockedBy: request.blockedBy,
          acceptedSessionId: accepting,
          answers: answered ?? undefined,
          claims,
        }),
      });
      await finish.startRound();
      await applySideEffects(write, task, from, gate);
      return viewOfTask(userId, task, write.transaction);
    },
    request.committed,
  );
};

export const moveTask = async (
  userId: number,
  actor: MoveActor,
  taskId: number,
  request: MoveRequest,
): Promise<TaskView> => performMove(userId, actor, taskId, { ...request, via: 'move' });

/*
 * The owner's answer to a card filed with fileForOwner, given in the chat of the session that filed
 * it (planning/owner.ts asks there first): the move the owner would make on the card, to inProgress
 * with the decision (a rejection's note is the owner's words), so ownerDecision reads it the same.
 * The asking session is not woken by it: the answer reaches that session as the result of the call
 * that waited on the chat. Refused with 409 when the card no longer waits on the owner, answered on
 * the board meanwhile.
 */
export const answerInChat = async (
  userId: number,
  taskId: number,
  answer: { decision: 'approved' } | { decision: 'rejected'; words: string },
): Promise<TaskView> =>
  performMove(userId, { kind: 'owner' }, taskId, {
    to: 'inProgress',
    decision: answer.decision,
    ...(answer.decision === 'rejected' ? { reason: answer.words } : {}),
    via: 'move',
    inChat: true,
  });

// accept_task: the assigned agent's session starts a queued card. `committed` runs once the accept
// has committed and before its change is told to the watchers (write.ts inBoardTransaction).
export const acceptTask = async (
  userId: number,
  actor: Extract<MoveActor, { kind: 'agent' }>,
  taskId: number,
  committed?: (accepted: TaskView) => Promise<void>,
): Promise<TaskView> =>
  performMove(userId, actor, taskId, { to: 'inProgress', via: 'accept', committed });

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
 * behind move_task. The hub files one on its own account too (actor kind 'hub', rulesSync/conflicts.ts):
 * no session asked, so no session is woken by the answer.
 */
export const fileForOwner = async (
  write: Write,
  actor: Extract<MoveActor, { kind: 'agent' }> | { kind: 'hub' },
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
