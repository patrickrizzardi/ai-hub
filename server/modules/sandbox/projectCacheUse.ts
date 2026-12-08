const liveLaunches = new Map<string, number>();
const trims = new Map<string, Promise<void>>();

const forget = (cacheKey: string): void => {
  const remaining = (liveLaunches.get(cacheKey) ?? 1) - 1;
  if (remaining === 0) liveLaunches.delete(cacheKey);
  else liveLaunches.set(cacheKey, remaining);
};

export const holdProjectCache = async (
  cacheKey: string,
  trimWhileNoLaunchIsLive: () => Promise<void>,
): Promise<() => void> => {
  for (;;) {
    const trimming = trims.get(cacheKey);
    if (trimming === undefined) break;
    await trimming.catch(() => undefined);
  }
  const wasQuiet = (liveLaunches.get(cacheKey) ?? 0) === 0;
  liveLaunches.set(cacheKey, (liveLaunches.get(cacheKey) ?? 0) + 1);
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    forget(cacheKey);
  };
  if (!wasQuiet) return release;
  const trimmed = trimWhileNoLaunchIsLive().finally(() => {
    trims.delete(cacheKey);
  });
  trims.set(cacheKey, trimmed);
  try {
    await trimmed;
  } catch (error) {
    release();
    throw error;
  }
  return release;
};
