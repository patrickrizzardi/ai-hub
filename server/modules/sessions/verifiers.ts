import { endedWithoutVerdict } from '../board/verify';
import type { VerificationRound } from '../board/verify';
import { onVerificationRound } from '../board/write';
import { dispatch, hubAttachOf } from './dispatch';
import { onSettled } from './turns';

/*
 * The sessions side of verification (board/verify.ts). Each round a board write committed is
 * launched here: one fresh session per verifier, all at once, under the id written on its row, in
 * the card's project (its shared folder, mounted read-only, sessions/runOptions.ts), with the
 * round's framing as its first message and no parent, so no other session's transcript reaches it.
 * A launch that fails (the agent is not attached to the card's project, no account) records that
 * verifier as ending without a verdict, with the reason. A verifier session that settles with no
 * verdict in is recorded the same way, once; a settle of any other session finds no open row and
 * does nothing.
 */

const failed =
  (what: string) =>
  (error: unknown): void => {
    console.error(what, error);
  };

const launch = (round: VerificationRound): void => {
  for (const { agentId, sessionId } of round.launches) {
    dispatch({
      userId: round.userId,
      agentId,
      projectId: round.projectId,
      newSessionId: sessionId,
      text: round.text,
      skipRelevance: true,
      attach: hubAttachOf,
    }).catch(async (error: unknown) => {
      const why = `it could not be started: ${error instanceof Error ? error.message : String(error)}`;
      await endedWithoutVerdict(sessionId, why).catch(
        failed(`Recording verifier session ${sessionId} as not started failed`),
      );
    });
  }
};

let watching = false;

// Registered once when the app is built (sessions/boardWake.ts watchTaskBoard).
export const watchVerifiers = (): void => {
  if (watching) return;
  watching = true;
  onVerificationRound(launch);
  onSettled(async (sessionId) => {
    await endedWithoutVerdict(sessionId, null).catch(
      failed(`Recording verifier session ${sessionId} as ending without a verdict failed`),
    );
  });
};
