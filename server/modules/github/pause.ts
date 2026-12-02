/*
 * Waits `ms`, or, given a signal, until it aborts; the abort listener goes with whichever comes
 * first. O(1) time and memory. Shared by the GitHub ops that poll or retry (wait_for_checks,
 * pr_list's re-reads, workflow_dispatch's read-back).
 */
export const pause = async (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise<void>((resolve) => {
    const stopped = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stopped);
      resolve();
    }, ms);
    signal?.addEventListener('abort', stopped, { once: true });
  });
