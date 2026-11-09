import type { SessionMode } from '../../../shared/validation/Session';
import type { RunOptions, startTurn, Turn } from '../claude/execute';
import { dropScratch, makeScratch } from '../projects/workspace';
import { currentRedactor } from '../secrets/userRedactor';
import { noting } from './noting';
import type { Emit } from './noting';
import { noteRunMode } from './reports';
import { holdNudge, runningTurn } from './turns';
import type { StartTurn } from './turns';

/*
 * How dispatch.ts starts each turn of a session: with the session's runner, options and events,
 * the turn's mode noted for its report (reports.ts), its nudges held while the session is paused
 * (turns.ts holdNudge), and for a session with no project, its scratch folder made as the run
 * starts and removed as it closes.
 */

export type Runner = typeof startTurn;

// What every turn of a session runs with: the same owner, options and events (each turn works out
// its own account as it starts, claude/execute.ts).
export interface TurnSetup {
  sessionId: string;
  userId: number;
  options: RunOptions;
  // the mode the options were built for
  mode: SessionMode;
  emit: Emit;
  // true for a session with no project: each run makes its scratch folder and removes it at close
  scratch: boolean;
}

/*
 * A no-project session's run closes: its scratch folder goes, unless the registry holds another run
 * of the session by then. This runs before turns.ts takes the closed run out of the registry (its
 * handler is attached first) and so before anything can start the next run, which therefore always
 * makes its folder after this removal, never before it.
 */
const dropScratchAfter = (sessionId: string, turn: Turn): void => {
  const close = (): void => {
    const now = runningTurn(sessionId);
    if (now === undefined || now === turn) dropScratch(sessionId);
  };
  turn.done.then(close, close);
};

export const turnStarter =
  ({ sessionId, userId, options, mode, emit, scratch }: TurnSetup, runner: Runner): StartTurn =>
  (prompt, resume, carried, { runId, openingId }) => {
    noteRunMode(sessionId, mode);
    const run = (): Turn =>
      runner(prompt, { userId, id: sessionId, resume }, options, {
        // the words noting adds are scrubbed with the set the turn loaded as it started
        emit: noting(emit, (event) => currentRedactor(userId).value(event)),
        runId,
        openingId,
        // a paused session holds the nudges like its messages (turns.ts)
        holdNudge: (message) => holdNudge(sessionId, message),
        ...(carried.length === 0 ? {} : { carried }),
      });
    if (!scratch) return run();
    makeScratch(sessionId);
    try {
      const turn = run();
      dropScratchAfter(sessionId, turn);
      return turn;
    } catch (error) {
      dropScratch(sessionId);
      throw error;
    }
  };
