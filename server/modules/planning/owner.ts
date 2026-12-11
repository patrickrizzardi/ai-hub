import { NO_VERIFY_LENS } from '../../../shared/validation/Board';
import { QUESTION_TEXT_MAX } from '../../../shared/validation/SessionQuestion';
import type { PlanChatWhy, PlanOutcome, PlanWait } from '../../../shared/validation/PlanSession';
import Session from '../../database/models/Session';
import { BoardError } from '../board/errors';
import { answerInChat, fileForOwner, ownerDecision } from '../board/moves';
import { insertTask } from '../board/tasks';
import type { Write } from '../board/write';
import type { SessionWrite } from './finish';

/*
 * The one seam through which planning asks the owner something and hears the answer: every wait a
 * session has (an intent, a mission or a spend cap to approve, hard-to-undo items, a round past its
 * cap, a brainstorm probe or bank question, and the checkpoints: the intent read-back, the
 * unknowns and spikes, the approach pick and the whole draft) goes out through askOwner and comes
 * back through ownerReply.
 *
 * Chat first, card as the fallback. askOwner files a card in the caller's project, blocked on the
 * owner (board/moves.ts fileForOwner), whose blocked reason the hub writes from the stored answer,
 * so what the owner answers is that answer whatever the title and notes say; the card records the
 * session that filed it (tasks.planSessionId); and the planning session waits (status awaiting). The
 * card is the durable record, and the owner can always answer it: Approve, Reject with a note (their
 * own words), or a move elsewhere that decides nothing. Their move wakes the agent's run
 * (sessions/boardWake.ts), and the next planning call reads it with ownerReply and takes it in
 * (sessions.ts settle).
 *
 * When the call has a chat (caller.chat: plan_answer, whose run belongs to an agent the owner talks
 * to directly), askOwner also queues the question for the owner's chat in that same session, to run
 * once the write has committed (pass.afterWrite), as a choice between approving (ask.approve) and
 * leaving it on the card, with the question tool's Other for the owner's own words. The call waits
 * on that question for the tool's wait (sessions/planChat.ts). The owner's answer is written onto
 * the card as their decision (board/moves.ts answerInChat: approve is Approved, their words are a
 * rejection's note), so ownerReply and everything after it read it the same way whichever surface
 * answered, and the call reads the session again to give the agent the settled result. When nobody
 * answers in chat (no page of the owner's is open, they chose the card, the wait ran out, the run
 * ended) the card stands and the session waits as it does with no chat; an answer given on the card
 * while the chat waits closes the chat question with the same answer.
 */

export interface OwnerAsk {
  on: PlanWait;
  // the card's title: what is asked, in a line
  title: string;
  // the card's notes: the context the owner may want
  notes: string;
  // the card's blocked reason: what the owner answers, written by the hub from the stored answer
  reason: string;
  // what the owner decides on, free of how to answer it on a card: the chat shows it under the title
  detail: string;
  // what approving means, in a few words: the chat's first choice
  approve: string;
}

export type OwnerReply =
  | { state: 'waiting' }
  | { state: 'approved' }
  // the owner's own words: a rejection's note on the card
  | { state: 'replied'; words: string }
  // the card is gone, or the owner moved it on without a decision, with their reason when given
  | { state: 'withdrawn'; note: string | null };

export type OwnerPass = Pick<
  SessionWrite,
  'write' | 'caller' | 'session' | 'outcomes' | 'bump' | 'afterWrite' | 'heard'
>;

// A question put to the owner's chat: the text, and the two options the hub offers (the hub adds
// Other after them).
export interface ChatQuestion {
  question: string;
  approve: string;
  leave: string;
}

// What the chat came back with: the owner approved or wrote their own words, or nothing was decided
// there and `why` says how the question ended.
export type ChatReply =
  { state: 'approved' } | { state: 'words'; words: string } | { state: 'none'; why: PlanChatWhy };

// Asks the owner in the session's own chat about the card and waits (sessions/planChat.ts). Never
// throws: a question that could not be asked answers none.
export type ChatAsk = (question: ChatQuestion, taskId: number) => Promise<ChatReply>;

type Awaiting = Extract<PlanOutcome, { kind: 'awaiting' }>;

const TITLE_MAX = 300;

const LEAVE_ON_CARD = 'Answer later on the card';

// What the owner's own words do for each wait, finishing "Choose Other and type your own words ...".
const WORDS_DO: Record<PlanWait, string> = {
  intent: 'to send the intent back with your reason; the planner proposes again',
  mission: 'to send the mission back with your reason; the planner proposes again',
  cap: 'to send the spend cap back with the cap you want; the planner answers again',
  round: 'to send the round back with your reason; the planner answers again',
  risk: 'to send the items back with your reason; the planner answers again',
  probe: 'to answer this question yourself',
  bank: 'to answer this question yourself',
  readBack: 'to correct the reading; the planner rewrites it against your words and asks you again',
  spikes: 'to add or cut; the planner answers again against your words and you see the list again',
  approach:
    'to pick another approach (name it as listed) or to send the planner back to the approach with your words',
  draft:
    'to send the draft back; start with the key of the question it is about (such as O8:) to reopen that question and everything built on it, or leave the key out and the planner places your note',
};

// The chat's question for an ask whose card is `taskId`, as markdown: the title as a heading, what
// is decided, then a list with one line per answer (approving first); the detail is cut
// to fit the question's limit, the card holding the rest.
export const chatQuestionOf = (ask: OwnerAsk, taskId: number): ChatQuestion => {
  const title = ask.title.length > TITLE_MAX ? `${ask.title.slice(0, TITLE_MAX - 1)}…` : ask.title;
  const head = `### ${title}`;
  const how = [
    '**Your options**',
    '',
    `- **${ask.approve}**: approves it`,
    `- **Other**: type your own words ${WORDS_DO[ask.on]}`,
    `- **${LEAVE_ON_CARD}**: leaves it on card #${taskId} of your board`,
  ].join('\n');
  // 4: the blank line between the head and the detail, and between the detail and the options
  const room = QUESTION_TEXT_MAX - head.length - how.length - 4;
  const detail =
    ask.detail.length > room
      ? `${ask.detail.slice(0, Math.max(0, room - 40))}… (the card has the rest)`
      : ask.detail;
  return {
    question: `${head}\n\n${detail}\n\n${how}`,
    approve: ask.approve,
    leave: LEAVE_ON_CARD,
  };
};

/*
 * Puts the card's question to the owner's chat and takes in what came back, once the write that
 * filed the card has committed. An answer is written onto the card as the owner's decision; a card
 * the owner answered on the board meanwhile (409) already has theirs, which stands. `outcome` is
 * the awaiting line the call reports, told why the chat did not settle it.
 */
const askInChat = async (
  pass: OwnerPass,
  chat: ChatAsk,
  ask: OwnerAsk,
  outcome: Awaiting,
): Promise<void> => {
  const { taskId } = outcome;
  const reply = await chat(chatQuestionOf(ask, taskId), taskId);
  if (reply.state === 'none') {
    outcome.chat = reply.why;
    // asked and waited on (not skipped): the card may have been answered meanwhile
    if (reply.why !== 'away' && reply.why !== 'refused') {
      pass.heard.push({ taskId, inChat: false });
    }
    return;
  }
  try {
    await answerInChat(
      pass.caller.userId,
      taskId,
      reply.state === 'approved'
        ? { decision: 'approved' }
        : { decision: 'rejected', words: reply.words },
    );
  } catch (error) {
    if (!(error instanceof BoardError && error.kind === 'conflict')) {
      console.error(`Recording the owner's chat answer on card ${taskId} failed`, error);
      outcome.chat = 'failed';
      pass.heard.push({ taskId, inChat: false });
      return;
    }
  }
  pass.heard.push({ taskId, inChat: true });
};

// Asks the owner and makes the session wait on the answer; answers the card's id, which the stored
// answer keeps (taskId) so ownerReply can read it.
export const askOwner = async (pass: OwnerPass, key: string, ask: OwnerAsk): Promise<number> => {
  const { write, caller, session } = pass;
  const actor = { kind: 'agent', agentId: caller.agentId, sessionId: caller.sessionId } as const;
  const run = await Session.findOne({
    attributes: ['projectId'],
    where: { id: caller.sessionId, userId: caller.userId },
    transaction: write.transaction,
  });
  const task = await insertTask(
    write,
    actor,
    {
      title: ask.title.length > TITLE_MAX ? `${ask.title.slice(0, TITLE_MAX - 1)}…` : ask.title,
      notes: ask.notes,
      projectId: run?.projectId ?? null,
    },
    {
      planSessionId: session.id,
      verifyLenses: [NO_VERIFY_LENS],
      verifyNoneReason: 'A question for the owner; the owner answers it, nothing is built',
    },
  );
  await fileForOwner(write, actor, task, ask.reason);
  await pass.bump({ status: 'awaiting' });
  const outcome: Awaiting = { kind: 'awaiting', on: ask.on, key, taskId: task.id, chat: null };
  pass.outcomes.push(outcome);
  if (caller.chat !== undefined) {
    const { chat } = caller;
    pass.afterWrite.push(async () => askInChat(pass, chat, ask, outcome));
  }
  return task.id;
};

// The owner's answer to what askOwner asked, read from the card and its history.
export const ownerReply = async (write: Write, taskId: number): Promise<OwnerReply> => {
  const answer = await ownerDecision(write, taskId);
  if (answer.state === 'waiting') return { state: 'waiting' };
  if (answer.state === 'withdrawn') return { state: 'withdrawn', note: answer.note };
  return answer.decision === 'approved'
    ? { state: 'approved' }
    : { state: 'replied', words: answer.note ?? '' };
};
