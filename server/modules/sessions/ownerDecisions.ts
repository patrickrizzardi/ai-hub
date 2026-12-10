import Session from '../../database/models/Session';
import { hubToolLimits } from '../claude/tools/settings';
import { hubSettings } from '../settings/hubSettings';
import { fileOwnerCard } from './ownerCards';
import { talksToOwnerDirectly } from './ownerQuestions';
import type { ClosedRun } from './runLog';

/*
 * The catch for a decision an agent buried in a reply (guard 2 of card #2054). The reply check after
 * every finished run (ownerReply.ts, ownerReplyModel.ts: the one Haiku call per reply the hub
 * already makes) also names `decision` when the reply needs something only the owner can decide and
 * the work waits on it. Not every question is one: the model is told to leave out rhetorical
 * questions, optional offers, questions the reply answers itself, status lines ending in a question
 * mark, and questions to anyone but the owner.
 *
 * A decision is not filed at once, because the owner often answers in the chat. It waits the
 * same wait as ask_user_question (the hub's tool wait, claude/tools/settings.ts), and is dropped by:
 *  - the owner's own message to the session in that time (cancelDecisionCard, called where the hub
 *    takes the owner's message, dispatch.ts): they answered in the chat or chose to ignore it;
 *  - a later reply of the session being read (watchDecision again), which replaces it: with a
 *    decision, the new one; without, nothing is left pending.
 * When the wait ends the card is filed (ownerCards.ts fileOwnerCard, titled from the decision, the
 * reply as its notes) unless the session already has a card waiting on the owner, so an ask the
 * agent filed itself, or an earlier card of the hub's, is never doubled. Only a session the owner
 * talks to directly is watched (ownerQuestions.ts talksToOwnerDirectly), which also covers leads
 * that lack the board grants to file such a card themselves: the hub files it for them.
 *
 * Pending decisions are process memory, as every wait in the hub is: a restart drops them.
 */

const NOTES_REPLY_MAX = 100_000;

const pending = new Map<string, Timer>();

export const cancelDecisionCard = (sessionId: string): void => {
  const timer = pending.get(sessionId);
  if (timer === undefined) return;
  clearTimeout(timer);
  pending.delete(sessionId);
};

const fileDecisionCard = async (
  { userId, sessionId, lastReply }: ClosedRun,
  agentId: number,
  decision: string,
): Promise<void> => {
  try {
    await fileOwnerCard(
      { userId, sessionId, agentId },
      {
        title: decision,
        notes: `The agent asked this in its last reply to you in session ${sessionId}:\n\n${lastReply.slice(0, NOTES_REPLY_MAX)}`,
        reason:
          'You did not answer in the chat, so it waits here. Approve, or Reject with your answer or reasons as the note: the agent gets both.',
      },
      { onlyIfNoneOpen: true },
    );
  } catch (error) {
    console.error(`Filing the card for the decision session ${sessionId} asked failed`, error);
  }
};

/*
 * Takes in what the reply check read for a stored verdict: drops what the session had pending and,
 * with a decision, starts its wait unless `superseded` says the owner or a newer run got in first.
 * Never throws.
 */
export const watchDecision = async (
  run: ClosedRun,
  decision: string | null,
  superseded: () => boolean,
): Promise<void> => {
  const { userId, sessionId } = run;
  cancelDecisionCard(sessionId);
  if (decision === null) return;
  try {
    if (!(await talksToOwnerDirectly({ userId, sessionId }))) return;
    const session = await Session.findOne({
      attributes: ['agentId'],
      where: { id: sessionId, userId },
    });
    if (session?.agentId === null || session === null) return;
    const { agentId } = session;
    const { waitMs } = hubToolLimits(await hubSettings());
    // the owner's message, or a newer run, came while this was being set up
    if (superseded()) return;
    cancelDecisionCard(sessionId);
    const timer = setTimeout(() => {
      pending.delete(sessionId);
      fileDecisionCard(run, agentId, decision).catch(() => undefined);
    }, waitMs);
    timer.unref();
    pending.set(sessionId, timer);
  } catch (error) {
    console.error(`Watching the decision session ${sessionId} asked failed`, error);
  }
};
