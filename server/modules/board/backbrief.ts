import Agent from '../../database/models/Agent';
import Session from '../../database/models/Session';
import Task from '../../database/models/Task';
import type {
  BackbriefInput,
  BackbriefReason,
  TaskBackbrief,
} from '../../../shared/validation/Backbrief';
import type { BlockedBy, Decision, TaskStatus } from '../../../shared/validation/Board';
import { delegatorReach } from '../org/reach';
import type { DelegateTarget } from '../org/reach';
import { startLeadFor, wakeLeads } from '../planning/wake';
import type { LeadStart } from '../planning/wake';
import { fenced } from './checks';
import { BoardError } from './errors';
import type { MoveActor } from './permission';
import { sightOf } from './visibility';
import { awaitsBrief, setStatus } from './write';
import type { Write } from './write';

/*
 * The backbrief at accept (.claude/plans/board-contract.md, "Moves", and the Execution section of
 * .claude/plans/planning-tool-decisions.md). A worker accepts a card with a backbrief: the task and
 * its end state in its own words (confirmation), how it will do the work (backbrief), and a list of
 * what is ambiguous (ambiguities, which may be empty). The hub stores it on the card (tasks.backbrief,
 * migration 68) and decides whether the work waits for the worker's leader:
 *
 *  - the leader is the agent of the session that dispatched the worker when that agent leads the
 *    worker (a delegate line from its seat to the worker's), else the worker's nearest lead (the
 *    order org/reach.ts delegatorReach gives), else the owner;
 *  - the accept waits when the delegate line from that leader to the worker has its back brief switch
 *    on (the owner has no line, so never by the switch), the card is high-risk, or the ambiguity list
 *    is not empty. Otherwise the accept goes through as before, its history line carrying the
 *    backbrief, which is only logged.
 *
 * Waiting: the hub moves the card from queued to blocked, on 'lead' with the leader woken as a
 * planning session's confirmation card wakes one (planning/wake.ts wakeLeads, startLeadFor), or on
 * 'patrick' through the approval flow when no seat leads the worker. The blocked reason is written by
 * the hub, holding the worker's words fenced and labelled as theirs, and no agent can edit it.
 *
 * Answering (answerBrief, from moves.ts): only a lead of the worker or the owner moves such a card out
 * of blocked (permission.ts). A move to inProgress approves (the owner's carries decision 'approved'
 * on a card blocked on 'patrick'): the card goes to inProgress held by the worker's session, which is
 * woken with the answer and any note. Any other move rejects and needs a reason: the card goes back
 * to queued, whatever status the move named, and the worker's session is woken with the reason to
 * accept again with a new backbrief. The worker's own moves and a grant holder's decide nothing:
 * they are refused.
 */

const REASON_TEXT: Record<BackbriefReason, string> = {
  line: 'the delegate line from its leader asks for a back brief',
  highRisk: 'the card is high-risk',
  ambiguities: 'the worker lists ambiguities',
};

// Why the accept waits for the leader; empty when it does not.
export const briefReasons = (
  lineSwitch: boolean,
  highRisk: boolean,
  ambiguities: number,
): Array<BackbriefReason> => [
  ...(lineSwitch ? (['line'] as const) : []),
  ...(highRisk ? (['highRisk'] as const) : []),
  ...(ambiguities > 0 ? (['ambiguities'] as const) : []),
];

// The worker's leader (see the header), or null for the owner.
const leaderOf = async (
  write: Write,
  worker: Extract<MoveActor, { kind: 'agent' }>,
): Promise<DelegateTarget | null> => {
  const { targets } = await delegatorReach(write.userId, worker.agentId);
  if (targets.length === 0) return null;
  const run = await Session.findOne({
    attributes: ['parentSessionId'],
    where: { id: worker.sessionId, userId: write.userId },
    transaction: write.transaction,
  });
  const parentId = run?.parentSessionId ?? null;
  const parent =
    parentId === null
      ? null
      : await Session.findOne({
          attributes: ['agentId'],
          where: { id: parentId, userId: write.userId },
          transaction: write.transaction,
        });
  return targets.find((target) => target.agentId === parent?.agentId) ?? targets[0] ?? null;
};

const agentName = async (write: Write, agentId: number): Promise<string> =>
  (
    await Agent.findOne({
      attributes: ['name'],
      where: { id: agentId, userId: write.userId },
      transaction: write.transaction,
    })
  )?.name ?? `#${agentId}`;

// The worker's words, each fenced and labelled as theirs.
const briefBody = (brief: BackbriefInput): Array<string> => [
  "Confirmation, the task and its end state (the worker's own words, not the hub's):",
  fenced(brief.confirmation),
  "Backbrief, how it will do the work (the worker's own words, not the hub's):",
  fenced(brief.backbrief),
  ...(brief.ambiguities.length === 0
    ? ['Ambiguities: none listed.']
    : [
        "Ambiguities (the worker's own words, not the hub's):",
        fenced(brief.ambiguities.map((item) => `- ${item}`).join('\n')),
      ]),
];

// The history line of an accept that waited for nothing.
const loggedNote = (brief: BackbriefInput): string =>
  ['Accepted with this backbrief; nothing waited on it.', ...briefBody(brief)].join('\n');

const HOW_LEAD =
  "To approve, move this card to inProgress, with a reason holding your answers to the ambiguities: the card becomes the worker's and it is woken with your reason. To reject, move it anywhere else with a reason: the card goes back to queued, whatever status you named, and the worker is woken with your reason to brief again.";

const HOW_OWNER =
  'Approve to let the worker start: the card becomes its own in inProgress. Reject with a note to send the card back to queued: the note reaches the worker, which accepts it again with a new backbrief. Any other move also sends it back to queued and needs a reason.';

// The blocked reason the hub writes for a waiting accept: what the leader answers.
const waitingReason = (
  brief: BackbriefInput,
  who: { worker: string; leader: string | null; reasons: ReadonlyArray<BackbriefReason> },
): string =>
  [
    `${who.worker} accepted this card with the backbrief below, and the work waits for ${who.leader === null ? "Patrick's" : `its lead ${who.leader}'s`} answer before it starts: ${who.reasons.map((reason) => REASON_TEXT[reason]).join(', ')}.`,
    ...briefBody(brief),
    who.leader === null ? HOW_OWNER : HOW_LEAD,
  ].join('\n');

/*
 * The accept itself, on the locked queued card the accept rules allowed (moves.ts acceptTask): stores
 * the backbrief and either moves the card to inProgress held by the worker's session, or blocks it on
 * the leader and wakes them. Answers the start of a lead session to make once the write has
 * committed (startLeader), or null.
 */
export const acceptWithBrief = async (
  write: Write,
  worker: Extract<MoveActor, { kind: 'agent' }>,
  task: Task,
  brief: BackbriefInput,
): Promise<LeadStart | null> => {
  const leader = await leaderOf(write, worker);
  const reasons = briefReasons(leader?.backBrief === true, task.highRisk, brief.ambiguities.length);
  let waitsOn: BlockedBy | null = null;
  if (reasons.length > 0) waitsOn = leader === null ? 'patrick' : 'lead';
  const record: TaskBackbrief = {
    ...brief,
    agentId: worker.agentId,
    sessionId: worker.sessionId,
    at: new Date().toISOString(),
    waitsOn,
    leaderAgentId: leader?.agentId ?? null,
    reasons,
    state: waitsOn === null ? 'logged' : 'waiting',
  };
  await task.update({ backbrief: record }, { transaction: write.transaction });
  if (waitsOn === null) {
    await setStatus(write, task, {
      to: 'inProgress',
      actor: worker,
      note: loggedNote(brief),
      acceptedSessionId: worker.sessionId,
    });
    return null;
  }
  await setStatus(write, task, {
    to: 'blocked',
    actor: { kind: 'hub' },
    note: waitingReason(brief, {
      worker: await agentName(write, worker.agentId),
      leader: leader?.name ?? null,
      reasons,
    }),
    blockedBy: waitsOn,
  });
  if (leader === null) return null;
  const woken = await wakeLeads(
    write,
    { userId: write.userId, sessionId: worker.sessionId },
    [leader.agentId],
    { id: task.id, projectId: task.projectId },
  );
  return woken.wake === 'started'
    ? {
        userId: write.userId,
        agentId: leader.agentId,
        projectId: woken.projectId,
        card: { id: task.id, title: task.title },
        on: { kind: 'backbrief' },
      }
    : null;
};

// Starts the session of a lead that had none to wake, after the accept's write (wake.ts
// startLeadFor); a failure is logged there and the card waits for the lead's next run.
export const startLeader = async (start: LeadStart): Promise<void> => {
  await startLeadFor(start);
};

// Where an answer to a waiting backbrief sends the card: inProgress for an approval, queued for any
// other move.
export const briefTarget = (to: TaskStatus, decision: Decision | undefined): TaskStatus =>
  to === 'inProgress' && decision !== 'rejected' ? 'inProgress' : 'queued';

const answerNotice = (
  task: Task,
  answer: { approved: boolean; by: string; reason: string },
): string => {
  const { approved, by, reason } = answer;
  const said = reason === '' ? [] : [`${by}'s note (their words, not the hub's):`, fenced(reason)];
  return approved
    ? [
        `Your backbrief for card #${task.id} "${task.title}" was approved by ${by}. The card is yours in inProgress: start the work, break it into steps with update_task addSteps, and set its status with move_task before you end.`,
        ...said,
      ].join('\n')
    : [
        `Your backbrief for card #${task.id} "${task.title}" was rejected by ${by}, and the card is back in queued. Do not start the work.`,
        ...said,
        'Accept it again with accept_task and a backbrief that answers this.',
      ].join('\n');
};

/*
 * A lead's or the owner's answer to a waiting backbrief (see the header), on the locked card, once
 * moves.ts has checked the move's reason and decision and, for an approval, the dependency gate.
 * `to` is briefTarget's. A rejection with no reason is refused: the reason is what the worker briefs
 * again from.
 */
export const answerBrief = async (
  write: Write,
  actor: MoveActor,
  task: Task,
  move: { to: TaskStatus; reason: string },
): Promise<void> => {
  const { to, reason } = move;
  const { backbrief } = task;
  if (backbrief === null) throw new Error('A card waiting on a backbrief has none');
  const approved = to === 'inProgress';
  if (!approved && reason === '') {
    throw new BoardError(
      'Rejecting a backbrief needs a reason: it reaches the worker, which briefs again from it',
      'invalid',
    );
  }
  const worker = await Session.findOne({
    attributes: ['id', 'agentId'],
    where: { id: backbrief.sessionId, userId: write.userId },
    transaction: write.transaction,
  });
  const holder =
    worker !== null && task.assignedAgentId !== null && worker.agentId === task.assignedAgentId
      ? worker.id
      : null;
  const by =
    actor.kind === 'agent' ? `your lead ${await agentName(write, actor.agentId)}` : 'Patrick';
  await task.update(
    { backbrief: { ...backbrief, state: approved ? 'approved' : 'rejected' } },
    { transaction: write.transaction },
  );
  let note = `Backbrief rejected: ${reason}`;
  if (approved) note = reason === '' ? 'Backbrief approved' : `Backbrief approved: ${reason}`;
  await setStatus(write, task, {
    to,
    actor,
    note,
    ...(approved && holder !== null ? { acceptedSessionId: holder } : {}),
    ...(holder === null
      ? {}
      : { notice: { sessionId: holder, text: answerNotice(task, { approved, by, reason }) } }),
  });
};

// The agents whose watch of the card gets the line on how to answer its backbrief
// (sessions/boardWake.ts): the leads of its assignee, while it waits on one. Null otherwise.
export const briefLeadsOf = async (
  userId: number,
  taskId: number,
): Promise<ReadonlySet<number> | null> => {
  const task = await Task.findOne({
    attributes: ['id', 'status', 'assignedAgentId', 'backbrief'],
    where: { id: taskId, userId },
  });
  if (task === null || !awaitsBrief(task) || task.assignedAgentId === null) return null;
  const { targets } = await delegatorReach(userId, task.assignedAgentId);
  return new Set(targets.map((target) => target.agentId));
};

/*
 * dispatch_agent's taskId (sessions/hubOps.ts): why the card cannot be the work of the agent the
 * caller dispatches, or null when it can. The card must be one the caller sees, queued and assigned to
 * that agent; a card the caller does not see reads as not found, as a missing one does.
 */
export const dispatchCardProblem = async (
  userId: number,
  callerAgentId: number,
  card: { taskId: number; agentId: number },
): Promise<string | null> => {
  const { taskId, agentId } = card;
  const { ids } = await sightOf(userId, callerAgentId);
  const task = ids.has(taskId)
    ? await Task.findOne({
        attributes: ['status', 'assignedAgentId'],
        where: { id: taskId, userId },
      })
    : null;
  if (task === null) return `card #${taskId} was not found among the cards you can see.`;
  if (task.assignedAgentId !== agentId) {
    return `card #${taskId} is not assigned to agent ${agentId}; only its assignee works it.`;
  }
  if (task.status !== 'queued') {
    return `card #${taskId} is ${task.status}; only a queued card is dispatched as the work.`;
  }
  return null;
};
