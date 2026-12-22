import * as v from 'valibot';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Session from '../../database/models/Session';
import type { SessionView } from '../../../shared/validation/Session';
import { passableAttachmentsOf } from '../images';
import { LibraryError } from '../library/errors';
import { liveWorktreeOf } from '../worktrees/store';
import { deliverHubMessage, sendHubMessage, dispatch, hubAttachOf } from './dispatch';
import type { ChildPlace } from './childStart';
import { carriedAttachmentsText } from './carriedAttachmentsText';
import { conversationText } from './handOffConversation';
import { moveHandovers, receiverDispatcher } from './handover';
import type { HoldFlags } from './holdRules';
import { holdDeliveries } from './turns';
import { HAND_OFF_NOW_TEXT, questionMessage } from './hubMessage';
import { markDelivered, moveQuestions, setAttachmentIds } from './questions';
import type { Question } from './questions';
import {
  copyAttachments,
  discardingOnFailure,
  hasAttachments,
  NO_ATTACHMENTS,
} from '../images/pass';
import type { AttachmentIds } from '../images/pass';
import { dispatcherOf, markHandedOff, reportTo } from './reports';
import {
  HandoffSchema,
  PREDECESSOR_HANDOFF_HEADER,
  handoffText,
  originalBriefText,
} from './replacementHandoff';
import type { Handoff } from './replacementHandoff';
import { isWaitingFor } from './runState';
import {
  findSession,
  ownedSession,
  publishSessionAndAbove,
  publishSessionsUpdated,
} from './sessions';
import { takeOverWorktree } from './worktreeHandoff';
import { publishWalkthrough } from './walkthroughs/store';
import { moveWalkthroughs } from './walkthroughs/handOffMove';

/*
 * Handing a session's work to a fresh successor (handOffSession), and asking a session to do it
 * (requestHandOff). The successor is the same agent in the same project and mode, under the same
 * parent, and carries on where the old one stopped: everything the old session owned moves to it, so
 * work running below the old session is never stopped and reports to the successor.
 *
 * One database transaction writes the successor's row (a copy of what the old session was served,
 * so its library and org chart text are not told again), and moves: the worktree (worktreeHandoff.ts
 * takeOverWorktree, whose run need not be idle, as the run that hands off is the old session's own),
 * every child's parentSessionId (a session the owner handed over to the old one included), the
 * watches and the held cards (the successor's acceptedSessionId), the sessions its pause held (their
 * pausedBy, pause.ts), and retires the old session with replacedBySessionId. A paused session's
 * successor is created held the same way (the holds and pausedBy copied from the old row, read under a
 * lock so a pause landing meanwhile waits for the commit), and holds its first message. Anything that fails rolls the lot back. Only after the commit does the
 * process's memory follow, each step synchronous: the old session's dispatcher is the successor's
 * (reports.ts), each child's pending report is owed to the successor (the way handover.ts does), the
 * hand-overs to the old session and its own are the successor's (handover.ts moveHandovers; a
 * restart rebuilds them from the moved rows, restoreHandovers), and the open ask_agent questions
 * are the successor's to answer (questions.ts). Then the successor's first run starts the way a
 * wake-up starts one, with the worktree note and the handoff as its first message, and the
 * questions are put in front of it. The first message is, in order: the worktree note (if any), the
 * original brief the chain was dispatched with (sessions.originalBrief, copied to each successor, so
 * a chain keeps the first one; replacementHandoff.ts originalBriefText), the conversation of the
 * chain's sessions (handOffConversation.ts, read before the transaction), the handoff, then the
 * attachments the chain's sessions hold (images/passableAttachments.ts: the successor may pass them on, so
 * it is told their ids).
 *
 * Refused, each naming its reason (a 409; a session that is not the user's is the same 404 as one
 * that does not exist): a retired session, a consult session, one already handed off or being handed
 * off, and one in a wait_for_agents, since its waited-for reports would be owed to a session that no
 * longer waits. A wait or a message to the old id is then refused with "handed off to <new id>"
 * (handedOff.ts), and its own last report says so in place of its reply (reports.ts).
 *
 * The push to the owner's clients is the successor's row, the old session's, each child's, and every
 * session above both (sessions.ts publishSessionAndAbove).
 */

const conflict = (message: string): LibraryError => new LibraryError(message, 'conflict');

// The sessions being handed off now, so a second call for one is refused instead of making two.
const handingOff = new Set<string>();

// Why this session cannot be handed off (or asked to hand off), or null.
const refusalOf = (session: Session): string | null => {
  if (session.replacedBySessionId !== null) {
    return `This session was already handed off to ${session.replacedBySessionId}.`;
  }
  if (session.retired) return 'This session is retired.';
  if (session.mode === 'consult') return 'A consult session cannot be handed off.';
  if (session.agentId === null) return "This session's agent no longer exists.";
  return null;
};

const sessionToHandOff = async (userId: number, sessionId: string): Promise<Session> => {
  const session = await ownedSession(userId, sessionId);
  const refused = refusalOf(session);
  if (refused !== null) throw conflict(refused);
  return session;
};

// The ids of the sessions whose parent is `parentId`.
const childIdsOf = async (userId: number, parentId: string): Promise<Array<string>> =>
  (await Session.findAll({ attributes: ['id'], where: { userId, parentSessionId: parentId } })).map(
    ({ id }) => id,
  );

interface Made {
  successorId: string;
  // the holds the old session carried when the transfer was written; the successor carries the same
  holds: HoldFlags;
  childIds: Array<string>;
  place: ChildPlace | null;
  firstMessage: string;
  publishWorktree: () => void;
  walkthroughIds: Array<string>;
}

// The one transaction (see the header); everything it writes commits together or not at all.
const transfer = async (
  old: Session,
  userId: number,
  handoff: Handoff,
  texts: { conversation: string; carriedAttachments: string | null },
): Promise<Made> => {
  const successorId = crypto.randomUUID();
  const ids = { userId, sessionId: successorId, projectId: old.projectId ?? 0 };
  return sequelize.transaction(async (transaction) => {
    // locked, so a pause landing meanwhile waits for the commit and finds the successor
    const pauseNow = await Session.findOne({
      where: { id: old.id, userId },
      attributes: [
        'paused',
        'pausedBy',
        'ownerHold',
        'agentHold',
        'pausedByAgentId',
        'holdStopped',
      ],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    const held = pauseNow ?? old;
    const { paused } = held;
    const pausedBy = pauseNow?.pausedBy ?? null;
    await Session.create(
      {
        id: successorId,
        accountId: old.accountId,
        pinnedAccountId: old.pinnedAccountId,
        userId,
        agentId: old.agentId,
        projectId: old.projectId,
        noProject: old.noProject,
        title: old.title,
        parentSessionId: old.parentSessionId,
        handedOver: old.handedOver,
        sentForTaskId: old.sentForTaskId,
        originalBrief: old.originalBrief,
        lineContext: old.lineContext,
        grantedHubTools: old.grantedHubTools,
        deliveredLibrary: old.deliveredLibrary,
        mode: old.mode,
        paused,
        pausedBy,
        ownerHold: held.ownerHold,
        agentHold: held.agentHold,
        pausedByAgentId: held.pausedByAgentId,
        holdStopped: held.holdStopped,
      },
      { transaction },
    );
    // the sessions the old session's pause held are held by its successor, so a resume aimed at the
    // successor still finds them (pause.ts)
    await Session.update(
      { pausedBy: successorId },
      { where: { userId, pausedBy: old.id }, transaction, silent: true },
    );
    const hasWorktree = old.projectId !== null && (await liveWorktreeOf(userId, old.id)) !== null;
    const taken = hasWorktree
      ? await takeOverWorktree(ids, old.id, { transaction, allowBusy: true })
      : null;
    const childIds = await childIdsOf(userId, old.id);
    await Session.update(
      { parentSessionId: successorId },
      { where: { userId, parentSessionId: old.id }, transaction, silent: true },
    );
    const moved = { successorId, oldId: old.id, userId };
    await sequelize.query(
      `UPDATE "taskWatches" SET "watcherSessionId" = :successorId
       WHERE "watcherSessionId" = :oldId AND "userId" = :userId`,
      { replacements: moved, transaction, type: QueryTypes.UPDATE },
    );
    await sequelize.query(
      `UPDATE "tasks" SET "acceptedSessionId" = :successorId
       WHERE "acceptedSessionId" = :oldId AND "userId" = :userId`,
      { replacements: moved, transaction, type: QueryTypes.UPDATE },
    );
    const walkthroughs = await moveWalkthroughs(moved, transaction);
    await Session.update(
      { retired: true, replacedBySessionId: successorId },
      { where: { id: old.id, userId }, transaction, silent: true },
    );
    // after the worktree's note: the original brief, the conversation, then the handoff
    const afterNote = [
      originalBriefText(old.originalBrief),
      texts.conversation,
      handoffText(handoff, PREDECESSOR_HANDOFF_HEADER),
      ...walkthroughs.notes,
      ...(texts.carriedAttachments === null ? [] : [texts.carriedAttachments]),
    ].join('\n\n');
    return {
      successorId,
      holds: { owner: held.ownerHold, agent: held.agentHold },
      childIds,
      place: taken === null ? null : { cwd: taken.cwd, gitDir: taken.gitDir, note: afterNote },
      // the first message: the worktree's note, then what follows it
      firstMessage: taken === null ? afterNote : taken.note,
      publishWorktree: taken === null ? (): void => undefined : taken.publish,
      walkthroughIds: walkthroughs.ids,
    };
  });
};

// Moves what the process keeps in memory to the successor (see the header); synchronous.
const followInMemory = (
  userId: number,
  old: Session,
  made: Made,
): Array<ReturnType<typeof moveQuestions>[number]> => {
  const { successorId, childIds } = made;
  // before the successor's first message, which then waits for the resume (turns.ts)
  if (made.holds.owner) holdDeliveries(successorId, userId, 'owner');
  if (made.holds.agent) holdDeliveries(successorId, userId, 'agent');
  const dispatcher = dispatcherOf(old.id);
  if (dispatcher !== undefined) reportTo(successorId, dispatcher);
  for (const childId of childIds) {
    if (dispatcherOf(childId)?.to === old.id) {
      reportTo(childId, receiverDispatcher(userId, successorId));
    }
  }
  moveHandovers(userId, old.id, successorId);
  markHandedOff(old.id, successorId);
  return moveQuestions(old.id, successorId);
};

/*
 * Copies the attachments an open question carried from the retired answerer's session into the
 * successor's, with the same copy every attachment route uses (images/pass.ts), tagged with the
 * asker's name. The originals stay in the retired session, claimed by the message that carried
 * them, so only copies can ride the question again. None when it carried none, or when they cannot
 * be copied (the message that carried them was never delivered, so they are not passable yet): the
 * question then says so instead of arriving without them unannounced.
 */
const copiesForSuccessor = async (
  userId: number,
  retiredId: string,
  successorId: string,
  question: Question,
): Promise<{ copies: AttachmentIds; lost: boolean }> => {
  if (question.attachmentIds.length === 0) return { copies: NO_ATTACHMENTS, lost: false };
  try {
    const copies = await copyAttachments({
      userId,
      fromSessionId: retiredId,
      toSessionId: successorId,
      senderAgentName: question.askerName,
      ids: question.attachmentIds,
      kinds: 'both',
    });
    setAttachmentIds(question.id, [...copies.imageIds, ...copies.fileIds]);
    return { copies, lost: false };
  } catch (error) {
    console.error(
      `Copying the attachments of question ${question.id} to ${successorId} failed`,
      error,
    );
    return { copies: NO_ATTACHMENTS, lost: true };
  }
};

// Puts an open question, with its attachments, in front of the answerer's successor.
const putQuestion = async (
  userId: number,
  retiredId: string,
  successorId: string,
  question: Question,
): Promise<void> => {
  const { copies, lost } = await copiesForSuccessor(userId, retiredId, successorId, question);
  let attachments: 'none' | 'attached' | 'lost' = 'none';
  if (hasAttachments(copies)) attachments = 'attached';
  else if (lost) attachments = 'lost';
  await discardingOnFailure({ userId, sessionId: successorId, copies }, async () =>
    deliverHubMessage(userId, successorId, {
      text: questionMessage(
        {
          questionId: question.id,
          sessionId: question.askerId,
          agentName: question.askerName,
          text: question.text,
        },
        attachments,
      ),
      fromSessionId: question.askerId,
      attachments: copies,
    }),
  );
};

// Hands the user's session to a fresh successor (see the header); the successor's view.
export const handOffSession = async (
  userId: number,
  sessionId: string,
  handoff: Handoff,
): Promise<SessionView> => {
  const given = v.parse(HandoffSchema, handoff);
  const old = await sessionToHandOff(userId, sessionId);
  if (isWaitingFor(old.id, 'agents')) {
    throw conflict(
      'This session is in a wait_for_agents; the reports it waits for would be owed to a session that no longer waits. End the wait first.',
    );
  }
  if (handingOff.has(old.id)) throw conflict('This session is already being handed off.');
  handingOff.add(old.id);
  try {
    // read before anything is written, so a transcript that cannot be read leaves no successor
    const conversation = await conversationText(userId, old, {
      briefIsShown: old.originalBrief !== null,
    });
    const carriedAttachments = carriedAttachmentsText(await passableAttachmentsOf(userId, old.id));
    const made = await transfer(old, userId, given, { conversation, carriedAttachments });
    made.publishWorktree();
    await Promise.all(made.walkthroughIds.map(async (id) => publishWalkthrough(userId, id)));
    const asked = followInMemory(userId, old, made);
    publishSessionAndAbove(made.successorId);
    publishSessionAndAbove(old.id);
    publishSessionsUpdated(userId, made.childIds);
    await start(userId, old, made);
    for (const question of asked) {
      putQuestion(userId, old.id, made.successorId, question).then(
        () => {
          markDelivered(question.id);
        },
        (error: unknown) => {
          console.error(
            `Putting question ${question.id} to successor ${made.successorId} failed`,
            error,
          );
        },
      );
    }
    return await findSession(userId, made.successorId);
  } finally {
    handingOff.delete(old.id);
  }
};

// The successor's first run, started as a wake-up starts one (dispatch.ts); the hand-off is made
// and stays when it fails to start, which the refusal says.
const start = async (userId: number, old: Session, made: Made): Promise<void> => {
  if (old.agentId === null) return;
  try {
    await dispatch({
      userId,
      agentId: old.agentId,
      projectId: old.projectId,
      newSessionId: made.successorId,
      ...(old.parentSessionId === null ? {} : { parentSessionId: old.parentSessionId }),
      mode: old.mode,
      text: made.firstMessage,
      skipRelevance: true,
      adopted: { place: made.place },
      attach: hubAttachOf,
    });
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    throw conflict(
      `The hand-off was made to session ${made.successorId}, but its first run did not start: ${why}`,
    );
  }
};

// Sends the session a hub message asking it to call hand_off now, the way a wake-up is sent (into
// its running run, else starting one). Refused as handOffSession refuses a session that cannot be
// handed off.
export const requestHandOff = async (userId: number, sessionId: string): Promise<void> => {
  const session = await sessionToHandOff(userId, sessionId);
  await sendHubMessage(userId, session.id, HAND_OFF_NOW_TEXT, null);
};
