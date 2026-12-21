export const fireRetriesAfter = (work: () => void): void => {
  const realSetTimeout = globalThis.setTimeout;
  const retries: Array<() => void> = [];
  globalThis.setTimeout = ((retry: () => void) => {
    retries.push(retry);
    return 0;
  }) as unknown as typeof setTimeout;
  try {
    work();
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
  for (const retry of retries) {
    retry();
  }
};
