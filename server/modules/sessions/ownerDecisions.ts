import Session from '../../database/models/Session';
import { hubToolLimits } from '../claude/tools/settings';
import { hubSettings } from '../settings/hubSettings';
import { fileOwnerCard } from './ownerCards';
import { talksToOwnerDirectly } from './ownerQuestions';
import type { ClosedRun } from './runLog';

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
