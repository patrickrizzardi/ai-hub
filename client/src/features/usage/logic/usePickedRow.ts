import { useEffect, useRef, useState } from 'react';

import { useEscape } from '@/lib/useEscape';

export interface Picked {
  readonly table: string;
  readonly key: string;
  readonly name: string;
}

export const pickRowId = (table: string, key: string): string => `${table}|${key}`;

const rowOf = (picked: Picked): HTMLElement | null =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-pick-row]')).find(
    (row) => row.dataset['pickRow'] === pickRowId(picked.table, picked.key),
  ) ?? null;

export interface PickedRow {
  readonly picked: Picked | null;
  readonly focusSignal: number;
  readonly pick: (table: string, key: string, name: string) => void;
  readonly close: () => void;
}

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
