import type { RefObject } from 'react';
import { useCallback, useRef } from 'react';

import { pinThreshold } from './useEndTracking';

interface AnchorHoldInput {
  readonly scroller: RefObject<HTMLDivElement | null>;
  readonly list: RefObject<HTMLDivElement | null>;
  readonly elements: RefObject<Map<string, HTMLElement>>;
  readonly pinned: RefObject<boolean>;
  readonly following: () => boolean;
  readonly refresh: () => void;
  readonly offsetOfRow: (key: string) => number | null;
}

export interface AnchorHold {
  readonly noteAnchor: () => void;
  readonly holdAnchor: () => void;
  readonly trackExtent: () => void;
  readonly readerScrolled: (element: HTMLElement) => void;
}

export const useAnchorHold = ({
  scroller,
  list,
  elements,
  pinned,
  following,
  refresh,
  offsetOfRow,
}: AnchorHoldInput): AnchorHold => {
  const anchor = useRef<{ readonly key: string; readonly offset: number } | null>(null);
  const extent = useRef({ height: 0, top: 0 });
  const ownScrollPending = useRef(false);
  const viewDisplaced = useRef(false);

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

  const bringAnchorBack = useCallback(
    (element: HTMLElement, held: { readonly key: string; readonly offset: number }): void => {
      const rowOffset = offsetOfRow(held.key);
      if (!viewDisplaced.current || rowOffset === null) {
        return;
      }
      const listTop = list.current?.getBoundingClientRect().top ?? 0;
      const above = listTop - element.getBoundingClientRect().top + element.scrollTop;
      const before = element.scrollTop;
      element.scrollTop = Math.max(0, above + rowOffset - held.offset);
      ownScrollPending.current ||= element.scrollTop !== before;
      refresh();
    },
    [list, offsetOfRow, refresh],
  );

  const holdAnchor = useCallback((): void => {
    const element = scroller.current;
    const held = anchor.current;
    if (element === null || held === null) {
      return;
    }
    const row = elements.current.get(held.key);
    if (row === undefined) {
      bringAnchorBack(element, held);
      return;
    }
    const shift =
      row.getBoundingClientRect().top - element.getBoundingClientRect().top - held.offset;
    if (Math.abs(shift) >= 1) {
      const before = element.scrollTop;
      element.scrollTop += shift;
      ownScrollPending.current ||= element.scrollTop !== before;
    } else {
      viewDisplaced.current = false;
    }
  }, [scroller, elements, bringAnchorBack]);

  const trackExtent = useCallback((): void => {
    const element = scroller.current;
    if (element === null) {
      return;
    }
    const { scrollHeight, scrollTop, clientHeight } = element;
    const before = extent.current;
    extent.current = { height: scrollHeight, top: scrollTop };
    if (following() || viewDisplaced.current) {
      return;
    }
    if (scrollHeight > before.height) {
      pinned.current = scrollHeight - scrollTop - clientHeight < pinThreshold;
    } else if (scrollHeight < before.height && scrollTop < before.top) {
      ownScrollPending.current = true;
      viewDisplaced.current = true;
    }
  }, [scroller, following, pinned]);

  const readerScrolled = useCallback(
    (element: HTMLElement): void => {
      const ours = ownScrollPending.current;
      ownScrollPending.current = false;
      extent.current = { height: element.scrollHeight, top: element.scrollTop };
      if (ours) {
        return;
      }
      viewDisplaced.current = false;
      pinned.current =
        element.scrollHeight - element.scrollTop - element.clientHeight < pinThreshold;
      noteAnchor();
    },
    [pinned, noteAnchor],
  );

  return { noteAnchor, holdAnchor, trackExtent, readerScrolled };
};
