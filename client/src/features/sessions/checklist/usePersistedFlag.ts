import { useCallback, useState } from 'react';

import { readStored, writeStored } from '@/lib/usePersistedChoice';

export const usePersistedFlag = (
  storageKey: string,
  initial: boolean,
): readonly [boolean, (next: boolean) => void] => {
  const [flag, setFlag] = useState(() =>
    readStored(storageKey, (stored) => (stored === null ? initial : stored === 'true'), initial),
  );
  const change = useCallback(
    (next: boolean): void => {
      setFlag(next);
      writeStored(storageKey, String(next));
    },
    [storageKey],
  );
  return [flag, change];
};
