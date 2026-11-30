import type { LibraryChangeDetail } from '../../../shared/validation/LibraryChange';
import { untilOfHours } from '../../../shared/validation/SshAccess';
import type { SshUntil } from '../../../shared/validation/SshAccess';
import { HubToolError } from '../claude/tools/contract';
import type { HubCaller, HubOps } from '../claude/tools/contract';
import type { HubToolLimits } from '../claude/tools/settings';
import { recordAccessEvent } from '../hostAccess/audit';
import type { AccessEventInput } from '../hostAccess/audit';
import { findAccessRow } from '../hostAccess/sshAccess';
import { requestRefusalText, requestStanding } from '../hostAccess/sshRequestAvailability';
import { findChange, moveToInbox, proposeChange } from '../library/changes';
import { asToolError } from './hubLibraryWrite';
import { sshAccessDecisionSentence } from './hubMessage';
import type { SshAccessDecision } from './hubMessage';
import { timeOrAbort } from './timeOrAbort';
import { talksToOwnerDirectly } from './ownerQuestions';
import { markSessionWaiting } from './sessions';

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
 *  - The decision, the withdrawals and the owner's Undo are sshAccessDecisions.ts (it needs
 *    dispatch.ts, which imports this file's op, so it cannot live here). It wakes a waiting call with
 *    deliverToWaiter, and the call reads the decision itself.
 *  - The command log. The request and its replacing are written here, its decision, a withdrawal and
 *    a refused approval there, as access events (hostAccess/audit.ts recordAccessEvent). A log write
 *    that fails is reported and never fails the request or the decision.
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

export type SshChange = Extract<LibraryChangeDetail, { kind: 'sshAccess' }>;

export const logEvent = async (event: AccessEventInput): Promise<void> => {
  const result = await recordAccessEvent(event);
  if (!result.ok) console.error('Logging an SSH access event failed', result.error);
};

export const eventOf = (
  change: SshChange,
): Omit<AccessEventInput, 'eventKind' | 'reason' | 'grantId'> => ({
  userId: 0,
  sessionId: change.proposerSessionId,
  agentId: change.proposerAgentId,
  requestId: change.id,
  accessUntil: change.proposed.until,
  accessLevel: change.proposed.level,
  accessAskedUntil: null,
});

// Whether the owner approved it for another time than the agent asked for (POST .../approve { until })
export const changedByOwner = (change: SshChange): boolean =>
  change.status === 'approved' && change.proposed.grantedUntil !== undefined;

// The decision as the agent is told it: for an approval, with when the access it wrote ends.
export const decisionOf = async (
  userId: number,
  change: SshChange,
): Promise<SshAccessDecision | null> => {
  const base = {
    changeId: change.id,
    name: change.proposed.name,
    layer: null,
    asked: null,
    note: change.decisionNote,
    replacedById: change.replacedById,
  };
  if (change.status === 'approved') {
    const layer = change.targetId === null ? null : await findAccessRow(userId, change.targetId);
    return {
      ...base,
      status: 'approved',
      layer: layer === null ? null : { until: layer.until, endsAt: layer.expiresAt },
      asked: changedByOwner(change) ? change.proposed.until : null,
    };
  }
  if (
    change.status === 'rejected' ||
    change.status === 'withdrawn' ||
    change.status === 'replaced'
  ) {
    return { ...base, status: change.status };
  }
  return null;
};

export const asSshChange = (change: LibraryChangeDetail): SshChange | null =>
  change.kind === 'sshAccess' ? change : null;

// How long the tool asked for: until, or the older hours; exactly one of them.
const askedUntil = (until: SshUntil | undefined, hours: number | null | undefined): SshUntil => {
  if ((until === undefined) === (hours === undefined)) {
    throw new HubToolError('give until, or the older hours, and not both and not neither');
  }
  return until ?? untilOfHours(hours ?? null);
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
    sshAccessRequest: async ({ hours, until: untilAsked, level = 'admin', reason, signal }) => {
      const until = askedUntil(untilAsked, hours);
      const refusal = requestRefusalText(await requestStanding(userId, agentId));
      if (refusal !== null) {
        throw new HubToolError(`your request was refused, so nothing was asked: ${refusal}`);
      }
      const direct = await talksToOwnerDirectly(caller);
      const chatUntil = direct ? new Date(Date.now() + limits.waitMs).toISOString() : null;
      const { entry, replaced } = await proposeChange(
        { userId, agentId, sessionId },
        { kind: 'sshAccess', targetId: null, fields: { agentId, until, level, chatUntil }, reason },
      ).catch((error: unknown) => {
        throw asToolError(error);
      });
      const changeId = entry.id;
      await logEvent({
        userId,
        sessionId,
        agentId,
        eventKind: 'requested',
        requestId: changeId,
        accessUntil: until,
        accessLevel: level,
        accessAskedUntil: null,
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
