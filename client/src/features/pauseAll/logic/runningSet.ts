import type { PauseAllState } from '@shared/validation/PauseAll';

export const countRunning = (state: PauseAllState, sessionIds: Iterable<string>): number => {
  const running = new Set(state.runningIds);
  let count = 0;
  for (const sessionId of sessionIds) if (running.has(sessionId)) count += 1;
  return count;
};
