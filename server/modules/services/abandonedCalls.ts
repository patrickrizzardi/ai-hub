export interface AbandonedCalls {
  untilDeadline: <T>(
    container: string,
    work: Promise<T>,
    deadline: { ms: number; gaveUp: Error },
  ) => Promise<T>;
  settle: (container: string) => Promise<void>;
}

export const createAbandonedCalls = (): AbandonedCalls => {
  const pendingByContainer = new Map<string, Set<Promise<void>>>();

  const track = (container: string, work: Promise<unknown>): void => {
    const pending = pendingByContainer.get(container) ?? new Set<Promise<void>>();
    const tracked: Promise<void> = work
      .then(
        () => undefined,
        () => undefined,
      )
      .then(() => {
        pending.delete(tracked);
        if (pending.size === 0) pendingByContainer.delete(container);
      });
    pending.add(tracked);
    pendingByContainer.set(container, pending);
  };

  return {
    untilDeadline: async (container, work, { ms, gaveUp }) => {
      const deadline = new Promise<never>((_resolve, reject) => {
        AbortSignal.timeout(ms).addEventListener(
          'abort',
          () => {
            reject(gaveUp);
          },
          { once: true },
        );
      });
      try {
        return await Promise.race([work, deadline]);
      } catch (error) {
        if (error === gaveUp) track(container, work);
        throw error;
      }
    },

    settle: async (container) => {
      await Promise.all(pendingByContainer.get(container) ?? []);
    },
  };
};
