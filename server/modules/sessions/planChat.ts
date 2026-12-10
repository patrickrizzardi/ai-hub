import type { QuestionAnswerBody } from '../../../shared/validation/SessionQuestion';
import type { BoardChange } from '../board/write';
import { onBoardChanges } from '../board/write';
import type { HubCaller } from '../claude/tools/contract';
import { HubToolError } from '../claude/tools/contract';
import type { HubToolLimits } from '../claude/tools/settings';
import { hasListener } from '../library/rowUpdated';
import type { ChatAsk } from '../planning/owner';
import { answerQuestion, askInSession } from './ownerQuestions';
import { QuestionError } from './questionError';

/*
 * How a planning call asks the owner in chat before the card (planning/owner.ts), through the
 * question tool's own machinery (ownerQuestions.ts askInSession): the same stored question in the
 * session's chat, the same wait (the hub's tool wait, which the call is bound by), the same close
 * when the run ends. The chat is tried only when the question could reach the owner:
 *  - no page of the owner's is open (rowUpdated.ts hasListener): nobody could answer, so the call
 *    does not stand waiting out the tool wait for a question no one will see, and answers `away`;
 *  - the session is not one the owner talks to directly (an agent dispatched or consulted it, or a
 *    verifier): the question tool refuses it, and the call answers `refused`.
 * Planning needs no grant of ask_user_question: a planning session asks the owner by its nature, and
 * plan_answer's own grant is the agent's right to.
 *
 * The question is a choice between approving and leaving it on the card, plus the tool's Other for
 * the owner's words. Answering the card on the board while the chat waits answers the chat question
 * too, with the same answer (watchCardAnswers), so the call returns at once with that answer rather
 * than after the wait, and the question the owner sees closed shows what they decided.
 */

type Caller = HubCaller & { agentId: number };

// The open chat question of each card a planning call waits on, by card id; `fromCard` is set once
// the owner's answer on the card has been passed on to the question.
const chats = new Map<number, { userId: number; questionId: string; fromCard: boolean }>();

// The wait is what is left of the tool's wait when the chat is asked, since the call began (the
// answer's checks and its write come first), so the call always ends inside the CLI's cap.
const MIN_WAIT_MS = 1_000;

export const planChat = (
  caller: Caller,
  limits: HubToolLimits,
  signal: AbortSignal | undefined,
): ChatAsk => {
  const began = Date.now();
  return async (ask, taskId) => {
    if (!hasListener(caller.userId)) return { state: 'none', why: 'away' };
    const waitMs = limits.waitMs - (Date.now() - began);
    if (waitMs < MIN_WAIT_MS) return { state: 'none', why: 'expired' };
    try {
      const outcome = await askInSession(
        caller,
        { ...limits, waitMs },
        { kind: 'choice', question: ask.question, options: [ask.approve, ask.leave] },
        {
          signal,
          filesCard: false,
          opened: (questionId) => {
            chats.set(taskId, { userId: caller.userId, questionId, fromCard: false });
          },
        },
      );
      if (outcome.state !== 'answered') return { state: 'none', why: outcome.state };
      // the answer came from the card, which already holds it: the call reads the card
      if (chats.get(taskId)?.fromCard === true) return { state: 'none', why: 'card' };
      const { picked, text } = outcome.answer;
      if (text !== null) return { state: 'words', words: text };
      return picked[0] === 0 ? { state: 'approved' } : { state: 'none', why: 'card' };
    } catch (error) {
      if (!(error instanceof HubToolError)) {
        console.error(`Asking the owner in chat for card ${taskId} failed`, error);
      }
      return { state: 'none', why: 'refused' };
    } finally {
      chats.delete(taskId);
    }
  };
};

// The answer the owner's move on the card gives the chat question: approve is the first option,
// their rejection's note is Other's words, and a move that decides nothing is the second option
// (leave it on the card).
const bodyOf = (change: Extract<BoardChange, { kind: 'moved' }>): QuestionAnswerBody => {
  const answered = change.answers;
  if (answered?.decision === 'approved') return { picked: [0], text: null };
  if (answered?.decision === 'rejected' && answered.note !== null) {
    return { picked: [], text: answered.note };
  }
  return { picked: [1], text: null };
};

/*
 * Registered once when the app is built (sessions/boardWake.ts watchTaskBoard): the owner moving a
 * card out of blocked while a planning call waits on its chat question answers that question with
 * the same decision. A question already answered or closed refuses it, which is the race the owner
 * lost, and nothing is done.
 */
export const watchCardAnswers = (): void => {
  onBoardChanges((userId, changes) => {
    for (const change of changes) {
      if (change.kind !== 'moved' || change.from !== 'blocked' || change.actor.kind !== 'owner') {
        continue;
      }
      const chat = chats.get(change.taskId);
      if (chat?.userId !== userId) continue;
      chat.fromCard = true;
      answerQuestion(userId, chat.questionId, bodyOf(change)).catch((error: unknown) => {
        if (!(error instanceof QuestionError)) {
          console.error(`Answering the chat question of card ${change.taskId} failed`, error);
        }
      });
    }
  });
};
