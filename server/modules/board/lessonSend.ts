import Agent from '../../database/models/Agent';
import Session from '../../database/models/Session';
import type { LessonSend, LessonView } from '../../../shared/validation/Lesson';
import { TurnError } from '../claude/runError';
import { ImageError } from '../images/errors';
import { LibraryError } from '../library/errors';
import { dispatch, hubAttachOf } from '../sessions/dispatch';
import { BoardError } from './errors';
import { findLesson, readyToSend, recordSent } from './lessons';

/*
 * The owner sends a lesson to an agent (POST /lessons/:id/send; shared/validation/Lesson.ts has the
 * shape and the rules). In this order:
 *  1. the target is checked to be the owner's: another user's session or agent, or one that does
 *     not exist, is a 404 before anything is written;
 *  2. the lesson is approved by the owner's move unless it is approved already (lessons.ts
 *     readyToSend), which commits on its own; a stale version, or a lesson sent before, is a 409;
 *  3. the message is handed over, with the line that tells the agent to call
 *     mark_lesson_applied once the change is made (markAppliedLine), by the sessions dispatch,
 *     exactly as the chat's send is (sessions/dispatch.ts): the agent and project checks, the account and the secrets are its;
 *     a new session is titled after the lesson, not its message, whose opening line every lesson
 *     shares;
 *  4. the session it went to and the time are stored (lessons.ts recordSent).
 * A dispatch that refuses after step 2 leaves the lesson approved and not sent: the answer is a 409
 * that says so, carrying the lesson as it now is, and the owner can send it again. One send of a
 * lesson runs at a time in this process; a second while one is on its way is a 409 too, so a double
 * click never hands the message over twice.
 *
 * The events of the turn a send starts go to the session's channel (dispatch.ts hubAttachOf), where
 * any page following the session gets them; the new session's row reaches the owner's clients as
 * every new session's does.
 */

const sending = new Set<string>();

const assertTarget = async (userId: number, target: LessonSend['target']): Promise<void> => {
  if ('sessionId' in target) {
    if ((await Session.count({ where: { id: target.sessionId, userId } })) === 0) {
      throw new BoardError('Session not found', 'notFound');
    }
    return;
  }
  if ((await Agent.count({ where: { id: target.agentId, userId } })) === 0) {
    throw new BoardError('Agent not found', 'notFound');
  }
};

// What a dispatch refusal says, when it was written to be shown; anything else is logged.
const reasonOf = (error: unknown): string => {
  if (
    error instanceof LibraryError ||
    error instanceof TurnError ||
    error instanceof ImageError ||
    error instanceof BoardError
  ) {
    return error.message;
  }
  console.error('Sending a lesson failed', error);
  return 'Something went wrong';
};

// Closing line the hub adds to every sent lesson, after the owner's own message: it tells the
// receiving agent how to close the lesson itself (mark_lesson_applied), which the message the owner
// edits cannot be relied on to say.
const markAppliedLine = (id: number): string =>
  `When the change target is changed and its end state checked, call mark_lesson_applied with lessonId ${id} to mark this lesson applied. Do not call it before then.`;

const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

export const sendLesson = async (
  userId: number,
  id: number,
  send: LessonSend,
): Promise<LessonView> => {
  await assertTarget(userId, send.target);
  const key = `${userId}:${id}`;
  if (sending.has(key)) {
    throw new BoardError(
      `Lesson ${id} is being sent already`,
      'conflict',
      await findLesson(userId, id),
    );
  }
  sending.add(key);
  try {
    const { view, approvedNow } = await readyToSend(userId, id, send.version);
    const sessionId = await dispatch({
      userId,
      ...('sessionId' in send.target
        ? { sessionId: send.target.sessionId, revive: true }
        : {
            agentId: send.target.agentId,
            projectId: send.target.projectId,
            title: `Lesson: ${view.class}`,
          }),
      text: `${send.message}\n\n${markAppliedLine(id)}`,
      attach: hubAttachOf,
    }).catch(async (error: unknown) => {
      const reason = sentence(reasonOf(error));
      throw new BoardError(
        approvedNow
          ? `The lesson is approved, but it was not sent: ${reason} Send it again from the lesson.`
          : `The lesson was not sent: ${reason}`,
        'conflict',
        await findLesson(userId, id),
      );
    });
    return await recordSent(userId, id, sessionId);
  } finally {
    sending.delete(key);
  }
};
