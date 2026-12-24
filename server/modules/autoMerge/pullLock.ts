const tails = new Map<string, Promise<void>>();

export const withPullLock = async <Result>(
  projectId: number,
  prNumber: number,
  work: () => Promise<Result>,
): Promise<Result> => {
  const key = `${projectId}:${prNumber}`;
  const previous = tails.get(key) ?? Promise.resolve();
  const run = previous.then(work);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  tails.set(key, tail);
  try {
    return await run;
  } finally {
    if (tails.get(key) === tail) tails.delete(key);
  }
};
