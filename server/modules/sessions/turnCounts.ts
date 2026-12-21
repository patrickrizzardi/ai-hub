type CountListener = (userId: number) => void;

const countListeners = new Set<CountListener>();

export const onCountsChange = (listener: CountListener): void => {
  countListeners.add(listener);
};

export const countsChanged = (userId: number): void => {
  for (const listener of countListeners) listener(userId);
};
