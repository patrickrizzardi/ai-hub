import { useCallback, useState } from 'react';

const read = (storageKey: string, initial: boolean): boolean => {
  try {
    const stored = window.localStorage.getItem(storageKey);
    return stored === null ? initial : stored === 'true';
  } catch {
    return initial;
  }
};

const store = (storageKey: string, value: boolean): boolean => {
  try {
    window.localStorage.setItem(storageKey, String(value));
    return true;
  } catch {
    return false;
  }
};

export const usePersistedFlag = (
  storageKey: string,
  initial: boolean,
): readonly [boolean, (next: boolean) => void] => {
  const [flag, setFlag] = useState(() => read(storageKey, initial));
  const change = useCallback(
    (next: boolean): void => {
      setFlag(next);
      store(storageKey, next);
    },
    [storageKey],
  );
  return [flag, change];
};
