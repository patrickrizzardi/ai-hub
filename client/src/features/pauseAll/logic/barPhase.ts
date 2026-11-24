import type { PauseAllState } from '@shared/validation/PauseAll';

/*
 * Which of the bar's four faces to draw (docs/mockups, Pause all frame C):
 *  - running   nothing is paused owner-wide: the run counts and Pause all
 *  - pausing   Pause all was clicked and some run has not stopped yet
 *  - paused    the owner-wide pause stands and every run has really stopped
 *  - resuming  Resume all was clicked and its answer has not come back
 * A click shows its face at once, before any push or answer; after that the server's state decides,
 * so "paused" only ever shows once `running` is 0.
 */
export type BarPhase = 'running' | 'pausing' | 'paused' | 'resuming';

interface PhaseInput {
  /** The last state the server gave; undefined before the first read. */
  readonly state: PauseAllState | undefined;
  readonly pauseRequested: boolean;
  readonly resumeRequested: boolean;
}

export const barPhaseOf = ({ state, pauseRequested, resumeRequested }: PhaseInput): BarPhase => {
  if (resumeRequested) return 'resuming';
  if (pauseRequested) return 'pausing';
  if (state === undefined || !state.allPaused) return 'running';
  return state.running > 0 ? 'pausing' : 'paused';
};

/** How many runs have stopped of those this Pause all set out to stop; null before the server has counted them. */
export const stopProgressOf = (
  state: PauseAllState | undefined,
): { readonly stopped: number; readonly total: number } | null => {
  if (state === undefined || !state.allPaused) return null;
  return {
    stopped: Math.max(0, state.toStop - state.running),
    total: Math.max(state.toStop, state.running),
  };
};
