/*
 * How long after a failed token measurement the breakdown leaves a user's measuring alone. A
 * failure is the user's token being refused or the API being out of reach (tokenMeter.ts), which
 * every measurement shares, and each attempt boots one CLI per text: retried on every GET /agents
 * it made the request take seconds (6 s seen in the sandbox). Within this window the breakdown
 * reports what depends on the measurement as pending without starting a CLI; the next request
 * after it tries once more, and a success clears it at once.
 */
export const MEASURE_RETRY_AFTER_MS = 30_000;

const failedAt = new Map<number, number>();

// O(1) time and memory
export const measuringPaused = (userId: number): boolean => {
  const at = failedAt.get(userId);
  return at !== undefined && Date.now() - at < MEASURE_RETRY_AFTER_MS;
};

export const noteMeasureFailure = (userId: number): void => {
  failedAt.set(userId, Date.now());
};

export const noteMeasureSuccess = (userId: number): void => {
  failedAt.delete(userId);
};
