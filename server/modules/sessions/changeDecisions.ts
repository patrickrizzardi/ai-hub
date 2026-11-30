import type { LibraryChangeDetail } from '../../../shared/validation/LibraryChange';
import { approveChange, rejectChange } from '../library/changes';
import { LibraryError } from '../library/errors';
import { moveSession, sendHubMessage } from './dispatch';
import { afterSshApprovalRefused, afterSshDecision } from './sshAccessDecisions';
import { gitDecisionMessage, libraryDecisionMessage, toolchainDecisionMessage } from './hubMessage';
import { gitOutcome } from './hubGit';

/*
 * The owner's decision on a library change request (library/changes.ts), and the hub message that
 * tells the proposing session the outcome (hubMessage.ts libraryDecisionMessage), an approval with
 * the item's id so a create's new id reaches the agent. The message goes
 * the way a wake-up or a take-back does (dispatch.ts sendHubMessage): into the session's running
 * run, else starting one, held while it is paused. It is sent after the decision is stored and
 * never waited on, so a session that cannot take it fails nothing; a session deleted since (its
 * proposerSessionId nulled) is told nothing. An approval refused (stale, a name taken, an apply
 * error) decided nothing, so it sends nothing.
 *
 * An SSH access request (kind sshAccess) is logged, and its agent told, by sshAccessRequests.ts
 * afterSshDecision.
 *
 * A toolchain request (kind toolchain, toolchains/toolchainRequestSpec.ts) is told in its own words
 * (hubMessage.ts toolchainDecisionMessage), always by a hub message: it never waits in a chat.
 *
 * A git request (kind git, worktrees/gated.ts) is told in its own words (gitDecisionMessage): what
 * the approval did, read back from what it acted on. One whose approval took the session's worktree
 * away (a merge, a removal) is delivered as a move (dispatch.ts moveSession): the run going stops and
 * the next works in the project's shared folder, read-only, so no step of it runs on in a folder
 * that is gone.
 */

const tellGit = async (
  userId: number,
  sessionId: string,
  change: Extract<LibraryChangeDetail, { kind: 'git' }>,
): Promise<void> => {
  const approved = change.status === 'approved';
  const { done, moved } = approved
    ? await gitOutcome(userId, change.proposed, change.targetId)
    : { done: '', moved: false };
  const text = gitDecisionMessage({
    changeId: change.id,
    name: change.proposed.name,
    approved,
    done,
    note: change.decisionNote,
    moved,
  });
  if (moved) moveSession(userId, sessionId, text);
  else await sendHubMessage(userId, sessionId, text, null);
};

const tell = (userId: number, change: LibraryChangeDetail): void => {
  if (change.kind === 'sshAccess') {
    // logged and told in its own way: a call waiting in the chat is woken, any other agent is sent
    // a message (sshAccessRequests.ts)
    afterSshDecision(userId, change).catch((error: unknown) => {
      console.error(`Finishing SSH access request ${change.id} failed`, error);
    });
    return;
  }
  if (change.proposerSessionId === null || change.status === 'pending') return;
  if (change.kind === 'toolchain') {
    const text = toolchainDecisionMessage({
      changeId: change.id,
      name: change.proposed.name,
      status: change.status === 'approved' ? 'approved' : 'rejected',
      note: change.decisionNote,
    });
    sendHubMessage(userId, change.proposerSessionId, text, null).catch((error: unknown) => {
      console.error(
        `Telling session ${change.proposerSessionId} of toolchain request ${change.id} failed`,
        error,
      );
    });
    return;
  }
  if (change.kind === 'git') {
    const sessionId = change.proposerSessionId;
    tellGit(userId, sessionId, change).catch((error: unknown) => {
      console.error(`Telling session ${sessionId} of git request ${change.id} failed`, error);
    });
    return;
  }
  const text = libraryDecisionMessage({
    changeId: change.id,
    kind: change.kind,
    name: change.status === 'approved' ? change.proposed.name : change.targetName,
    // set once applied: for a create, the id the new item was given
    itemId: change.status === 'approved' ? change.targetId : null,
    approved: change.status === 'approved',
    deleted: change.operation === 'delete',
    note: change.decisionNote,
  });
  sendHubMessage(userId, change.proposerSessionId, text, null).catch((error: unknown) => {
    console.error(
      `Telling session ${change.proposerSessionId} of change ${change.id} failed`,
      error,
    );
  });
};

export const approveAndTell = async (
  userId: number,
  id: number,
  body: unknown,
): Promise<LibraryChangeDetail> => {
  const change = await approveChange(userId, id, body).catch(async (error: unknown) => {
    // an access request the hub refused to approve is logged as an event; it stays pending
    if (error instanceof LibraryError) await afterSshApprovalRefused(userId, id, error.message);
    throw error;
  });
  tell(userId, change);
  return change;
};

export const rejectAndTell = async (
  userId: number,
  id: number,
  body: unknown,
): Promise<LibraryChangeDetail> => {
  const change = await rejectChange(userId, id, body);
  tell(userId, change);
  return change;
};
