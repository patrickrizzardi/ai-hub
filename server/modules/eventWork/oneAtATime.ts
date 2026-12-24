export const oneAtATime = <Key>(
  work: (key: Key) => Promise<void>,
): ((key: Key) => Promise<void>) => {
  const running = new Map<Key, { done: Promise<void>; askedAgain: boolean }>();
  return async (key) => {
    const underWay = running.get(key);
    if (underWay !== undefined) {
      underWay.askedAgain = true;
      return underWay.done;
    }
    const entry = { done: Promise.resolve(), askedAgain: false };
    const askedAgain = (): boolean => entry.askedAgain;
    entry.done = (async (): Promise<void> => {
      do {
        entry.askedAgain = false;
        await work(key);
      } while (askedAgain());
    })().finally(() => {
      running.delete(key);
    });
    running.set(key, entry);
    return entry.done;
  };
};
