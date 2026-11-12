import { useState } from 'react';

import { useEscape } from './useEscape';

/** A row of one of a tab's tables, picked for the side panel; the name is kept for a row that leaves the range. */
export interface Picked {
  readonly table: string;
  readonly key: string;
  readonly name: string;
}

export interface PickedRow {
  readonly picked: Picked | null;
  /** Counts the rows picked, so each pick moves focus into the side panel. */
  readonly focusSignal: number;
  /** Picks a row; the picked row again closes it. */
  readonly pick: (table: string, key: string, name: string) => void;
  readonly close: () => void;
}

/**
 * The row a tab's side panel shows: one row of one table at a time, picked by a click or Enter,
 * closed by the panel's button, by Escape, by picking it again, or by the tab (an account change).
 */
export const usePickedRow = (): PickedRow => {
  const [picked, setPicked] = useState<Picked | null>(null);
  const [focusSignal, setFocusSignal] = useState(0);
  const close = (): void => {
    setFocusSignal(0);
    setPicked(null);
  };
  useEscape(picked !== null, close);
  const pick = (table: string, key: string, name: string): void => {
    const same = picked?.table === table && picked.key === key;
    if (!same) {
      setFocusSignal((count) => count + 1);
    }
    setPicked(same ? null : { table, key, name });
  };
  return { picked, focusSignal, pick, close };
};
