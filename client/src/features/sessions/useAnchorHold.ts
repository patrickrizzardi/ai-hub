import type { RefObject } from 'react';
import { useCallback, useRef } from 'react';

interface AnchorHoldInput {
  readonly scroller: RefObject<HTMLDivElement | null>;
  readonly list: RefObject<HTMLDivElement | null>;
  readonly elements: RefObject<Map<string, HTMLElement>>;
}

export interface AnchorHold {
  readonly noteAnchor: () => void;
  readonly holdAnchor: () => void;
}

export const useAnchorHold = ({ scroller, list, elements }: AnchorHoldInput): AnchorHold => {
  const anchor = useRef<{ readonly key: string; readonly offset: number } | null>(null);

  const noteAnchor = useCallback((): void => {
    const element = scroller.current;
    anchor.current = null;
    if (element === null || list.current === null) {
      return;
    }
    const { top } = element.getBoundingClientRect();
    for (const row of list.current.children) {
      const key = (row as HTMLElement).dataset['rowKey'];
      if (key === undefined) {
        continue;
      }
      const rect = row.getBoundingClientRect();
      if (rect.bottom > top) {
        anchor.current = { key, offset: rect.top - top };
        return;
      }
    }
  }, [scroller, list]);

  const holdAnchor = useCallback((): void => {
    const element = scroller.current;
    const held = anchor.current;
    const row = held === null ? undefined : elements.current.get(held.key);
    if (element === null || held === null || row === undefined) {
      return;
    }
    const shift =
      row.getBoundingClientRect().top - element.getBoundingClientRect().top - held.offset;
    if (Math.abs(shift) >= 1) {
      element.scrollTop += shift;
    }
  }, [scroller, elements]);

  return { noteAnchor, holdAnchor };
};
