import { useCallback, useState } from 'react';

const read = <Choice extends string>(
  storageKey: string,
  choices: ReadonlyArray<Choice>,
  initial: Choice,
): Choice => {
  try {
    const stored = window.localStorage.getItem(storageKey);
    return choices.find((choice) => choice === stored) ?? initial;
  } catch {
    return initial;
  }
};

const store = (storageKey: string, choice: string): boolean => {
  try {
    window.localStorage.setItem(storageKey, choice);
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
  const [choice, setChoice] = useState(() => read(storageKey, choices, initial()));
  const change = useCallback(
    (next: Choice): void => {
      setChoice(next);
      store(storageKey, next);
    },
    [storageKey],
  );
  return [choice, change];
};
