import { endedWithoutVerdict } from '../board/verify';
import type { VerificationRound, VerifierLaunch } from '../board/verify';
import { seatCapsOf } from '../org/reach';
import { hubSettings } from '../settings/hubSettings';
import { onVerificationRound } from '../board/write';
import { dispatch, hubAttachOf } from './dispatch';
import { reservePlaces } from './places';
import { heldCount, onSettled } from './turns';

/*
 * The sessions side of verification (board/verify.ts). Each round a board write committed is
 * launched here: one fresh session per verifier, all at once, under the id written on its row, in
 * the card's project (its shared folder, mounted read-only, sessions/runOptions.ts), with the
 * round's framing as its first message, below the card's lead (board/verify.ts), which gets no report
 * from it: the hub collects the verdict.
 * A launch takes a place under the hub's running-agents limit and the agent's seat cap first, as a
 * dispatch does (places.ts). A launch that fails (the agent is not attached to the card's project, no
 * account, no place free) records that verifier as ending without a verdict, with the reason. A
 * verifier session that settles with no verdict in is recorded the same way, once, unless a Pause or
 * Stop cut its run short and it holds a message to carry on from: it is not done, and Resume continues
 * it (a Kill drops that message, so a killed verifier ends the round). A settle of any other session
 * finds no open row and does nothing.
 */

const failed =
  (what: string) =>
  (error: unknown): void => {
    console.error(what, error);
  };

const startVerifier = async (
  round: VerificationRound,
  { agentId, sessionId }: VerifierLaunch,
): Promise<void> => {
  const seat = (await seatCapsOf(round.userId, [agentId])).get(agentId);
  if (seat === undefined) throw new Error('its agent no longer exists');
  const { maxRunningSessions } = await hubSettings();
  const release = await reservePlaces(round.userId, seat, maxRunningSessions);
  try {
    await dispatch({
      userId: round.userId,
      agentId,
      projectId: round.projectId,
      newSessionId: sessionId,
      parentSessionId: round.leadSessionId,
      text: round.text,
      skipRelevance: true,
      attach: hubAttachOf,
    });
  } finally {
    release();
  }
};

const launch = (round: VerificationRound): void => {
  for (const verifier of round.launches) {
    startVerifier(round, verifier).catch(async (error: unknown) => {
      const why = `it could not be started: ${error instanceof Error ? error.message : String(error)}`;
      await endedWithoutVerdict(verifier.sessionId, why).catch(
        failed(`Recording verifier session ${verifier.sessionId} as not started failed`),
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
    if (heldCount(sessionId) > 0) return;
    await endedWithoutVerdict(sessionId, null).catch(
      failed(`Recording verifier session ${sessionId} as ending without a verdict failed`),
    );
  });
};
