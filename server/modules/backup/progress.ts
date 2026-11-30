/*
 * Lets a progress report through at most once per interval, the first one at once: the upload
 * reports after every 1 MiB piece, and each report that gets through costs a database write and a
 * push to the admin's page. A report held back is dropped, not delayed: the next one that gets
 * through carries the newer number, and the run's end pushes the final state itself. O(1) per call.
 */
export const PROGRESS_INTERVAL_MS = 2000;

export const throttledProgress = (options: {
  intervalMs: number;
  send: (bytesUploaded: number) => void;
  // milliseconds on a monotonic clock; a test passes its own
  clock?: () => number;
}): ((bytesUploaded: number) => void) => {
  const clock = options.clock ?? ((): number => performance.now());
  let lastSentAt: number | null = null;
  return (bytesUploaded: number): void => {
    const at = clock();
    if (lastSentAt !== null && at - lastSentAt < options.intervalMs) return;
    lastSentAt = at;
    options.send(bytesUploaded);
  };
};
