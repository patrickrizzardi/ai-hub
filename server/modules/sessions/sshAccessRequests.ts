import LibraryChange from '../../database/models/LibraryChange';
import type {
  LibraryChangeDetail,
  LibraryChangeEntry,
} from '../../../shared/validation/LibraryChange';
import { SshRequestSettingPutSchema } from '../../../shared/validation/SshAccess';
import type { SshRequestSetting } from '../../../shared/validation/SshAccess';
import type { SshSettingsView } from '../../../shared/validation/Server';
import { HubToolError } from '../claude/tools/contract';
import type { HubCaller, HubOps } from '../claude/tools/contract';
import type { HubToolLimits } from '../claude/tools/settings';
import { recordAccessEvent } from '../hostAccess/audit';
import type { AccessEventInput } from '../hostAccess/audit';
import { parseInput, succeed } from '../hostAccess/errors';
import type { HostAccessResult } from '../hostAccess/errors';
import { findAccessRow } from '../hostAccess/sshAccess';
import {
  readRequestSetting,
  requestRefusalText,
  requestStanding,
  writeRequestSetting,
} from '../hostAccess/sshRequestAvailability';
import { updateSshSettings } from '../hostAccess/sshSwitch';
import { findChange, moveToInbox, proposeChange, withdrawPending } from '../library/changes';
import { sendHubMessage } from './dispatch';
import { asToolError } from './hubLibraryWrite';
import { sshAccessDecisionMessage, sshAccessDecisionSentence } from './hubMessage';
import type { SshAccessDecision } from './hubMessage';
import { timeOrAbort } from './hubOps';
import { talksToOwnerDirectly } from './ownerQuestions';
import { markSessionWaiting, ownedSession } from './sessions';

/*
 * An agent's request for SSH access (the tool is claude/tools/sshAccessRequest.ts; the request is
 * a library change of kind sshAccess, hostAccess/sshRequestSpec.ts, so the Inbox, its approval and
 * its rejection are library/changes.ts's own). This file is what makes the tool work for the
 * session that calls it, and what the owner's decision, and the switches that withdraw a request,
 * do beside the change itself:
 *
 *  - Routing. A session the owner talks to directly (ownerQuestions.ts talksToOwnerDirectly) shows
 *    the request as a card in its chat only (the change is inChat: the Inbox does not list it) and
 *    the call waits for the owner's decision, up to the hub's wait (HubToolLimits.waitMs), like
 *    ask_user_question. With no decision by then, or when the run ends, the request moves to the
 *    Inbox (moveToInbox) and the call answers so; the decision reaches the agent later as a hub
 *    message. A session another agent started or holds never waits: the request is the Inbox's at
 *    once and the call answers "submitted as request N". What wakes a waiting call is process
 *    memory (`waiters`), the same as every hub tool wait; a restart moves every request waiting in
 *    a chat to the Inbox (library/changes.ts endChatHolds).
 *  - The decision. Approving or rejecting goes through changeDecisions.ts, which calls
 *    afterSshDecision: it logs the event, and tells the agent, either by waking the call that
 *    waits (which then reads the decision itself) or by a hub message.
 *  - The command log. The request, its replacing, its decision, a withdrawal and a refused approval
 *    are written to the log as access events (hostAccess/audit.ts recordAccessEvent). A log write
 *    that fails is reported and never fails the request or the decision.
 *  - Withdrawal. Turning asking off for an agent, or the user's SSH switch off, withdraws the
 *    requests waiting (library/changes.ts withdrawPending); each is logged and its agent told. The
 *    owner's Undo restores one (restoreChange).
 */

// The calls waiting on a request in chat, by the request's id: calling one wakes that call.
const waiters = new Map<number, () => void>();

// Wakes the call waiting on the request, if one is; answers whether one was.
export const deliverToWaiter = (changeId: number): boolean => {
  const wake = waiters.get(changeId);
  if (wake === undefined) return false;
  wake();
  return true;
};

type SshChange = Extract<LibraryChangeDetail, { kind: 'sshAccess' }>;

const WITHDRAWN_FOR_AGENT = 'the owner switched off asking for SSH access for your agent';
const WITHDRAWN_FOR_SSH = 'the owner switched SSH off';

const logEvent = async (event: AccessEventInput): Promise<void> => {
  const result = await recordAccessEvent(event);
  if (!result.ok) console.error('Logging an SSH access event failed', result.error);
};

const eventOf = (change: SshChange): Omit<AccessEventInput, 'eventKind' | 'reason' | 'grantId'> => ({
  userId: 0,
  sessionId: change.proposerSessionId,
  agentId: change.proposerAgentId,
  requestId: change.id,
  accessHours: change.proposed.hours,
});

// The decision as the agent is told it: for an approval, with when the access it wrote ends.
const decisionOf = async (userId: number, change: SshChange): Promise<SshAccessDecision | null> => {
  const base = {
    changeId: change.id,
    name: change.proposed.name,
    layerEnds: null,
    note: change.decisionNote,
    replacedById: change.replacedById,
  };
  if (change.status === 'approved') {
    const layer = change.targetId === null ? null : await findAccessRow(userId, change.targetId);
    return { ...base, status: 'approved', layerEnds: layer?.expiresAt ?? null };
  }
  if (change.status === 'rejected' || change.status === 'withdrawn' || change.status === 'replaced') {
    return { ...base, status: change.status };
  }
  return null;
};

const asSshChange = (change: LibraryChangeDetail): SshChange | null =>
  change.kind === 'sshAccess' ? change : null;

const tellAgent = async (userId: number, change: SshChange): Promise<void> => {
  const decision = await decisionOf(userId, change);
  if (decision === null || change.proposerSessionId === null) return;
  await sendHubMessage(userId, change.proposerSessionId, sshAccessDecisionMessage(decision), null);
};

/*
 * After the owner approved or rejected a request (changeDecisions.ts): logs the decision and tells
 * the agent. A call still waiting in the chat is woken and reads the decision itself, so it gets no
 * message; any other agent is sent one. Never throws: the decision is made and stays.
 */
export const afterSshDecision = async (
  userId: number,
  detail: LibraryChangeDetail,
): Promise<void> => {
  const change = asSshChange(detail);
  if (change === null || (change.status !== 'approved' && change.status !== 'rejected')) return;
  try {
    await logEvent({
      ...eventOf(change),
      userId,
      eventKind: change.status,
      grantId: change.status === 'approved' ? change.targetId : null,
      reason: change.status === 'approved' ? change.reason : change.decisionNote,
    });
    if (deliverToWaiter(change.id)) return;
    await tellAgent(userId, change);
  } catch (error) {
    console.error(`Telling session ${change.proposerSessionId} of request ${change.id} failed`, error);
  }
};

/*
 * After an approval the hub refused (the agent is gone or may not ask, SSH is off, no server): the
 * request stays pending and the refusal is logged as an event. Anything else that went wrong (a
 * request already decided, one that is not an access request) logs nothing.
 */
export const afterSshApprovalRefused = async (
  userId: number,
  id: number,
  message: string,
): Promise<void> => {
  try {
    const row = await LibraryChange.findOne({ where: { id, userId, kind: 'sshAccess' } });
    if (row === null || row.status !== 'pending') return;
    const proposed = row.proposed as { hours?: number | null };
    await logEvent({
      userId,
      sessionId: row.proposerSessionId,
      agentId: row.proposerAgentId,
      eventKind: 'refused',
      requestId: row.id,
      accessHours: proposed.hours ?? null,
      grantId: null,
      reason: message,
    });
  } catch (error) {
    console.error(`Logging the refused approval of request ${id} failed`, error);
  }
};

/*
 * Withdraws the user's waiting requests (all, or one agent's), logs each and tells its agent: a
 * call waiting in the chat is woken and answers it itself, any other agent gets a hub message.
 * Answers the entries withdrawn. Never throws past the withdrawal itself.
 */
const withdrawAndTell = async (
  userId: number,
  scope: { agentId?: number },
  why: string,
): Promise<Array<LibraryChangeEntry>> => {
  const entries = await withdrawPending(userId, { kind: 'sshAccess', ...scope }, why);
  for (const entry of entries) {
    try {
      const change = asSshChange(await findChange(userId, entry.id));
      if (change === null) continue;
      await logEvent({
        ...eventOf(change),
        userId,
        eventKind: 'withdrawn',
        grantId: null,
        reason: why,
      });
      if (!deliverToWaiter(change.id)) await tellAgent(userId, change);
    } catch (error) {
      console.error(`Telling the agent of the withdrawn request ${entry.id} failed`, error);
    }
  }
  return entries;
};

/*
 * The owner's switch "Can ask for SSH access" for one agent (SshAccess.ts PUT). Off withdraws the
 * agent's waiting requests; their ids come back for the Undo. 'invalid' for a bad body, 'notFound'
 * for another user's agent.
 */
export const changeRequestSetting = async (
  userId: number,
  agentId: number,
  body: unknown,
): Promise<HostAccessResult<SshRequestSetting>> => {
  const parsed = parseInput(SshRequestSettingPutSchema, body);
  if (!parsed.ok) return parsed;
  const written = await writeRequestSetting(userId, agentId, parsed.value.canAsk);
  if (!written.ok || parsed.value.canAsk) return written;
  const withdrawn = await withdrawAndTell(userId, { agentId }, WITHDRAWN_FOR_AGENT);
  return succeed({ ...written.value, withdrawnRequestIds: withdrawn.map(({ id }) => id) });
};

export const findRequestSetting = readRequestSetting;

/*
 * The user's SSH switch (Server.ts PATCH /server-settings). Turning it off withdraws every waiting
 * request of the user's agents; their ids come back for the Undo.
 */
export const changeSshSwitch = async (
  userId: number,
  body: unknown,
): Promise<SshSettingsView> => {
  const view = await updateSshSettings(userId, body);
  const withdrawn = view.sshEnabled ? [] : await withdrawAndTell(userId, {}, WITHDRAWN_FOR_SSH);
  return { ...view, withdrawnRequestIds: withdrawn.map(({ id }) => id) };
};

// Every request one of the user's sessions made, oldest first, whole; another user's session is
// 'notFound' as ownedSession answers it. What the chat reads to show its cards again after a reload.
export const listSessionRequests = async (
  userId: number,
  sessionId: string,
): Promise<Array<LibraryChangeDetail>> => {
  const session = await ownedSession(userId, sessionId);
  const rows = await LibraryChange.findAll({
    attributes: ['id'],
    where: { userId, kind: 'sshAccess', proposerSessionId: session.id },
    order: [['id', 'ASC']],
  });
  const details: Array<LibraryChangeDetail> = [];
  for (const { id } of rows) details.push(await findChange(userId, id));
  return details;
};

const submittedText = (changeId: number, replaced: Array<number>): string =>
  `Submitted as request ${changeId} for the owner's decision: it waits in their Inbox until they decide or you replace it, and never expires. You do not wait for it: carry on with what you can do without SSH access. The decision reaches you later as a message from the hub.${
    replaced.length === 0
      ? ''
      : ` It replaced your earlier request ${replaced.join(', ')}, which is no longer waiting.`
  }`;

const unansweredText = (changeId: number, endedByRun: boolean): string =>
  endedByRun
    ? `Your run ended before the owner decided request ${changeId}. It waits in the owner's Inbox and never expires; the decision reaches you later as a message from the hub.`
    : `The owner did not decide request ${changeId} while you waited. It now waits in the owner's Inbox and never expires; the decision reaches you later as a message from the hub. Carry on without the SSH access, and say in your closing reply what you assumed.`;

/*
 * The ssh_access_request tool's operation, bound to the calling session. Refused (HubToolError)
 * when the agent may not ask now: the owner switched asking off for it, SSH is off, or there is no
 * server; or when the library refuses the request (hours out of range, no reason, too many
 * waiting). Every call checks that again, so a switch turned off stops the next call at once.
 */
export const sshAccessRequestOps = (
  caller: HubCaller & { agentId: number },
  limits: HubToolLimits,
): Pick<HubOps, 'sshAccessRequest'> => {
  const { userId, sessionId, agentId } = caller;

  const waitForDecision = async (
    changeId: number,
    signal: AbortSignal | undefined,
  ): Promise<void> => {
    const wake = new AbortController();
    waiters.set(changeId, () => {
      wake.abort();
    });
    try {
      // the caller's run is blocked here, which its session view shows as waiting on the owner
      const resume = markSessionWaiting(userId, sessionId, 'owner');
      try {
        await timeOrAbort(limits.waitMs, wake.signal, signal);
      } finally {
        resume();
      }
    } finally {
      waiters.delete(changeId);
    }
  };

  return {
    sshAccessRequest: async ({ hours, reason, signal }) => {
      const refusal = requestRefusalText(await requestStanding(userId, agentId));
      if (refusal !== null) {
        throw new HubToolError(`your request was refused, so nothing was asked: ${refusal}`);
      }
      const direct = await talksToOwnerDirectly(caller);
      const chatUntil = direct ? new Date(Date.now() + limits.waitMs).toISOString() : null;
      let proposed;
      try {
        proposed = await proposeChange(
          { userId, agentId, sessionId },
          { kind: 'sshAccess', targetId: null, fields: { agentId, hours, chatUntil }, reason },
        );
      } catch (error) {
        throw asToolError(error);
      }
      const { entry, replaced } = proposed;
      const changeId = entry.id;
      await logEvent({
        userId,
        sessionId,
        agentId,
        eventKind: 'requested',
        requestId: changeId,
        accessHours: hours,
        grantId: null,
        reason: entry.reason,
      });
      for (const olderId of replaced) {
        const older = asSshChange(await findChange(userId, olderId));
        if (older !== null) {
          await logEvent({
            ...eventOf(older),
            userId,
            eventKind: 'replaced',
            grantId: null,
            reason: null,
          });
        }
        // a call still waiting on the earlier request answers that it was replaced
        deliverToWaiter(olderId);
      }
      if (!direct) return { changeId, state: 'submitted', text: submittedText(changeId, replaced) };

      await waitForDecision(changeId, signal);
      let change = asSshChange(await findChange(userId, changeId));
      if (change?.status === 'pending') {
        // the wait is over with no decision: the request is the Inbox's now
        if (await moveToInbox(userId, changeId)) {
          return {
            changeId,
            state: 'submitted',
            text: unansweredText(changeId, signal?.aborted === true),
          };
        }
        // decided in the moment between
        change = asSshChange(await findChange(userId, changeId));
      }
      const decision = change === null ? null : await decisionOf(userId, change);
      if (decision === null) {
        throw new Error(`Request ${changeId} has no decision to answer with`);
      }
      const note = decision.status === 'rejected' && decision.note !== null;
      return {
        changeId,
        state: 'decided',
        text: `${sshAccessDecisionSentence(decision)}${note ? `\nThe owner's note:\n${decision.note}` : ''}`,
      };
    },
  };
};
