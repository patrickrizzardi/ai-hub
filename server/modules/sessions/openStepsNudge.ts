import { cardsWithOpenStepsHeldBy } from '../board/openSteps';
import type { HubOps } from '../claude/tools/contract';
import { openStepsMessage } from './hubMessageBoard';
import { inboxOf } from './inbox';

/*
 * The nudge to tick steps: when a session lands work, by git_commit, artifact_create or
 * artifact_update, and a card it holds (inProgress, accepted by this session) has unticked steps,
 * the hub puts a message into the session's run naming the card and each open step. Agents that do
 * not commit (designers) land work as artifacts, so those are covered too.
 *
 * It wraps the three ops where a session's tool set is built (dispatch.ts hubToolsOf). The wrapped
 * call runs first and its result or error is returned unchanged: the nudge never blocks or fails
 * the tool call, a failure to send it is logged, and it follows only a call that succeeded. There is
 * no counter, so every landing with open steps nudges. The message goes by the session's own inbox
 * (inbox.ts, the hub's message path), which folds it into the running run at its next tool boundary.
 * A session that holds no inProgress card with an unticked step is sent nothing.
 */

type Landing = Pick<HubOps, 'git' | 'artifactCreate' | 'artifactUpdate'>;

const tell = async (sessionId: string, text: string): Promise<void> => {
  const inbox = inboxOf(sessionId);
  if (inbox === undefined) throw new Error('the session has no inbox');
  await inbox(text, null);
};

export const withOpenStepsNudge = <Ops extends Landing>(
  ops: Ops,
  caller: { userId: number; sessionId: string },
): Ops => {
  const nudge = async (): Promise<void> => {
    try {
      const cards = await cardsWithOpenStepsHeldBy(caller.userId, caller.sessionId);
      if (cards.length > 0) await tell(caller.sessionId, openStepsMessage(cards));
    } catch (error) {
      console.error(`Nudging session ${caller.sessionId} to tick its steps failed`, error);
    }
  };
  const after =
    <Args extends Array<unknown>, Result>(op: (...args: Args) => Promise<Result>) =>
    async (...args: Args): Promise<Result> => {
      const result = await op(...args);
      await nudge();
      return result;
    };
  return {
    ...ops,
    git: { ...ops.git, commit: after(ops.git.commit) },
    artifactCreate: after(ops.artifactCreate),
    artifactUpdate: after(ops.artifactUpdate),
  };
};
