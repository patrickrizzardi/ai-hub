import type { PlanWait } from '../../../shared/validation/PlanSession';
import Session from '../../database/models/Session';
import { fileForOwner, ownerDecision } from '../board/moves';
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
 * Today the answer path is the card: askOwner files a card in the caller's project, blocked on the
 * owner (board/moves.ts fileForOwner), whose blocked reason the hub writes from the stored answer,
 * so what the owner answers is that answer whatever the title and notes say; the card records the
 * session that filed it (tasks.planSessionId); and the planning session waits (status awaiting).
 * The owner answers on the card: Approve, Reject with a note (their own words), or a move elsewhere
 * that decides nothing. Their move wakes the agent's run (sessions/boardWake.ts), and the next
 * planning call reads it with ownerReply and takes it in (sessions.ts settle).
 *
 * The chat path plugs in here once ask_user_question is on main (.claude/plans/parked.md, "Planning
 * asks the owner on a card, never in chat"): askOwner still files the card, the durable record and
 * the fallback, and also queues the question for the caller's own chat after the write commits
 * (pass.afterWrite), as a choice of `approve` or the owner's own words (the question tool's Other).
 * An answer there is written onto the card as the owner's decision (approve: Approved; their words:
 * the note), so ownerReply and everything after it read it the same way; a question the chat cannot
 * ask (an agent the owner does not talk to directly) or that expires leaves the card to answer.
 */

export interface OwnerAsk {
  on: PlanWait;
  // the card's title: what is asked, in a line
  title: string;
  // the card's notes: the context the owner may want
  notes: string;
  // the card's blocked reason: what the owner answers, written by the hub from the stored answer
  reason: string;
  // what approving means, in a few words (the chat's first choice once the chat path exists)
  approve: string;
}

export type OwnerReply =
  | { state: 'waiting' }
  | { state: 'approved' }
  // the owner's own words: a rejection's note on the card
  | { state: 'replied'; words: string }
  // the card is gone, or the owner moved it on without a decision, with their reason when given
  | { state: 'withdrawn'; note: string | null };

export type OwnerPass = Pick<SessionWrite, 'write' | 'caller' | 'session' | 'outcomes' | 'bump'>;

const TITLE_MAX = 300;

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
    { planSessionId: session.id },
  );
  await fileForOwner(write, actor, task, ask.reason);
  await pass.bump({ status: 'awaiting' });
  pass.outcomes.push({ kind: 'awaiting', on: ask.on, key, taskId: task.id });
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
