import { createContext, useContext, useSyncExternalStore } from 'react';

import type { OpenRows } from '../logic/openRows';

export const OpenRowsContext = createContext<OpenRows | null>(null);

export const useOpenRows = (): OpenRows => {
  const rows = useContext(OpenRowsContext);
  if (rows === null) {
    throw new Error('A folding row is drawn outside a session stream');
  }
  return rows;
};

export const useRowOpen = (key: string): readonly [boolean, (open: boolean) => void] => {
  const rows = useOpenRows();
  const open = useSyncExternalStore(rows.subscribe, () => rows.isOpen(key));
  return [open, (next) => rows.setOpen(key, next)];
};
