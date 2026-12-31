import { useCallback, useState } from 'react';

export const readStored = <Value>(
  storageKey: string,
  parse: (stored: string | null) => Value,
  fallback: Value,
): Value => {
  try {
    return parse(window.localStorage.getItem(storageKey));
  } catch {
    return fallback;
  }
};

export const writeStored = (storageKey: string, value: string): boolean => {
  try {
    window.localStorage.setItem(storageKey, value);
    return true;
  } catch {
    return false;
  }
};

export const usePersistedChoice = <Choice extends string>(
  storageKey: string,
  choices: ReadonlyArray<Choice>,
  initial: () => Choice,
): readonly [Choice, (next: Choice) => void] => {
  const [choice, setChoice] = useState(() => {
    const fallback = initial();
    return readStored(
      storageKey,
      (stored) => choices.find((candidate) => candidate === stored) ?? fallback,
      fallback,
    );
  });
  const change = useCallback(
    (next: Choice): void => {
      setChoice(next);
      writeStored(storageKey, next);
    },
    [storageKey],
  );
  return [choice, change];
};
