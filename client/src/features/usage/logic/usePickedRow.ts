import { useEffect, useRef, useState } from 'react';

import { useEscape } from './useEscape';

/** A row of one of a tab's tables, picked for the side panel; the name is kept for a row that leaves the range. */
export interface Picked {
  readonly table: string;
  readonly key: string;
  readonly name: string;
}

/**
 * What marks a row (a table row, or a phone card) for `usePickedRow`: the table's id and the row's
 * key. A row carries it as `data-pick-row`, so closing the side panel can hand focus back to it.
 */
export const pickRowId = (table: string, key: string): string => `${table}|${key}`;

const rowOf = (picked: Picked): HTMLElement | null =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-pick-row]')).find(
    (row) => row.dataset['pickRow'] === pickRowId(picked.table, picked.key),
  ) ?? null;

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
 * When the panel closes with focus lost to the page (the panel held it and is gone, or on a phone
 * the list was hidden behind it), the row that opened it gets focus back; a close that leaves focus
 * on something else, such as the account switch, leaves it there.
 */
export const usePickedRow = (): PickedRow => {
  const [picked, setPicked] = useState<Picked | null>(null);
  const [focusSignal, setFocusSignal] = useState(0);
  const close = (): void => {
    setFocusSignal(0);
    setPicked(null);
  };
  useEscape(picked !== null, close);
  const was = useRef<Picked | null>(null);
  useEffect(() => {
    const before = was.current;
    was.current = picked;
    if (picked !== null || before === null) {
      return undefined;
    }
    // a frame later: on a phone the list is shown again by the render that follows this one
    const frame = requestAnimationFrame(() => {
      const held = document.activeElement;
      if (held === null || held === document.body) {
        rowOf(before)?.focus();
      }
    });
    return (): void => {
      cancelAnimationFrame(frame);
    };
  }, [picked]);
  const pick = (table: string, key: string, name: string): void => {
    const same = picked?.table === table && picked.key === key;
    if (!same) {
      setFocusSignal((count) => count + 1);
    }
    setPicked(same ? null : { table, key, name });
  };
  return { picked, focusSignal, pick, close };
};
