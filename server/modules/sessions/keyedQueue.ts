export interface KeyedQueue<K> {
  run: <T>(key: K, operation: () => Promise<T>) => Promise<T>;
  lastOf: (key: K) => Promise<void>;
  all: () => Array<Promise<void>>;
}

export const keyedQueue = <K>(): KeyedQueue<K> => {
  const tails = new Map<K, Promise<void>>();
  const settled = (): void => undefined;
  return {
    run: async <T>(key: K, operation: () => Promise<T>): Promise<T> => {
      const result = (tails.get(key) ?? Promise.resolve()).then(operation);
      const tail: Promise<void> = result.then(settled, settled).then(() => {
        if (tails.get(key) === tail) tails.delete(key);
      });
      tails.set(key, tail);
      return result;
    },
    lastOf: async (key) => tails.get(key) ?? Promise.resolve(),
    all: () => [...tails.values()],
  };
};
