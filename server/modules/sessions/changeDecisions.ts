import type { LibraryChangeDetail } from '../../../shared/validation/LibraryChange';
import { approveChange, findChange, publishChange, rejectChange } from '../library/changes';
import { markAsked } from '../library/changeAuthors';
import { LibraryError } from '../library/errors';
import Session from '../../database/models/Session';
import { moveSession, sendHubMessage } from './dispatch';
import { liveEndStored } from './handedOff';
import { afterSshApprovalRefused, afterSshDecision } from './sshAccessDecisions';
import type { CardReplacedNotice } from '../library/cardReplaced';
import {
  gitDecisionMessage,
  libraryDecisionMessage,
  libraryReplacedMessage,
  libraryReturnedMessage,
  toolchainDecisionMessage,
} from './hubMessage';
import { gitOutcome } from './hubGit';

/*
 * The owner's decision on a library change request (library/changes.ts), and the hub message that
 * tells the sessions that wrote to the card the outcome (hubMessage.ts libraryDecisionMessage), an
 * approval with the item's id so a create's new id reaches the agent. Every session that wrote to
 * the card is told, approved or rejected, create, update or delete, idle or running, each at the
 * live end of its hand-offs (a retired one is skipped): the owner ruled (card #3799) that a decision
 * wakes them, so the report of the session that woke reaches the leads above it. The message goes
 * the way a wake-up or a take-back does (dispatch.ts sendHubMessage): into the session's running
 * run, else starting one, held while it is paused. It is sent after the decision is stored and
 * never waited on, so a session that cannot take it fails nothing; a session deleted since (its
 * proposerSessionId nulled) is told nothing. An approval refused (stale, a name taken, an apply
 * error) decided nothing, so it sends nothing.
 *
 * A card an approval or a proposal found no longer applies to its item (library/changes.ts clash) is
 * sent back to its authors by askAuthorsToRedo: each author's session is sent libraryReturnedMessage,
 * and those it reached are marked asked, so the card reads "being updated by" them. An author whose
 * session cannot take the message (deleted, retired) is not asked; when none is, nobody can redo the
 * card and it can only be dismissed. The author's write for the item lands on the same card.
 *
 * A request a revision from the same job replaced (library/changePropose.ts) is told to the sessions
 * that wrote to it by tellReplaced.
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

const liveWriterSessions = async (
  change: Pick<LibraryChangeDetail, 'authors' | 'proposerSessionId'>,
): Promise<Array<string>> => {
  const written = new Set(
    [...change.authors.map(({ sessionId }) => sessionId), change.proposerSessionId].flatMap(
      (sessionId) => (sessionId === null ? [] : [sessionId]),
    ),
  );
  const live = new Set<string>();
  for (const sessionId of written) live.add(await liveEndStored(sessionId));
  const rows = await Session.findAll({
    where: { id: [...live], retired: false },
    attributes: ['id'],
  });
  return rows.map(({ id }) => id);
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
  liveWriterSessions(change)
    .then(async (sessions) => {
      await Promise.all(
        sessions.map(async (sessionId) =>
          sendHubMessage(userId, sessionId, text, null).catch((error: unknown) => {
            console.error(`Telling session ${sessionId} of change ${change.id} failed`, error);
          }),
        ),
      );
    })
    .catch((error: unknown) => {
      console.error(`Finding the sessions to tell of change ${change.id} failed`, error);
    });
};

const REDO_TOOL: Record<string, string> = {
  agent: 'write_agent',
  rule: 'write_rule',
  runbook: 'write_runbook',
  role: 'write_role',
  project: 'write_project',
  org: 'write_org',
};

/*
 * Sends a card with a clash back to its authors: each distinct session that wrote to it is sent the
 * clash and told to write the item again. The sessions the message reached are marked asked, and
 * the card is pushed, so it reads "being updated by" them. Never throws on a session that cannot
 * take the message: it is simply not asked. O(authors) sends.
 */
export const askAuthorsToRedo = async (userId: number, changeId: number): Promise<void> => {
  const change = await findChange(userId, changeId);
  const { clash } = change;
  const redoTool = REDO_TOOL[change.kind];
  if (change.status !== 'pending' || clash === null || !clash.redoable || redoTool === undefined) {
    return;
  }
  const text = libraryReturnedMessage({
    changeId,
    kind: change.kind,
    name: change.targetName,
    redoTool,
    clash: clash.text,
  });
  const sessions = [
    ...new Set(change.authors.flatMap(({ sessionId }) => (sessionId === null ? [] : [sessionId]))),
  ];
  const reached: Array<string> = [];
  for (const sessionId of sessions) {
    try {
      await sendHubMessage(userId, sessionId, text, null);
      reached.push(sessionId);
    } catch (error) {
      console.error(`Sending change ${changeId} back to session ${sessionId} failed`, error);
    }
  }
  await markAsked(userId, changeId, reached);
  await publishChange(userId, changeId);
};

/*
 * Tells the sessions that wrote to a request a revision from the same job replaced which request took
 * its place (library/changePropose.ts replaceCard). A session that cannot take the message (deleted,
 * retired) is skipped. O(sessions) sends.
 */
export const tellReplaced = async (userId: number, notice: CardReplacedNotice): Promise<void> => {
  for (const { sessionId, kept } of notice.sessions) {
    try {
      await sendHubMessage(
        userId,
        sessionId,
        libraryReplacedMessage({ replacedId: notice.replacedId, byId: notice.byId, kept }),
        null,
      );
    } catch (error) {
      console.error(
        `Telling session ${sessionId} change ${notice.replacedId} was replaced failed`,
        error,
      );
    }
  }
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
  if (change.status === 'pending' && change.clash?.redoable === true) {
    // the approval found the card no longer applies: its authors are asked to redo it
    await askAuthorsToRedo(userId, id);
    return findChange(userId, id);
  }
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
