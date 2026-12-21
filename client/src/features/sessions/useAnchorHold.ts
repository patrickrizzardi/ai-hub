import type { RefObject } from 'react';
import { useCallback, useRef } from 'react';

import { pinThreshold } from './useEndTracking';

const ownScrollWindowMs = 500;
const maxOwnTops = 8;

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
  readonly readerScrolledUnseen: () => boolean;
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
  const ownTops = useRef<Array<{ readonly top: number; readonly at: number }>>([]);
  const viewDisplaced = useRef(false);

  const expectScrollEventAt = useCallback((top: number): void => {
    const now = performance.now();
    ownTops.current = [
      ...ownTops.current.filter(({ at }) => now - at < ownScrollWindowMs),
      { top, at: now },
    ].slice(-maxOwnTops);
  }, []);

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
      if (element.scrollTop !== before) {
        expectScrollEventAt(element.scrollTop);
      }
      refresh();
    },
    [list, offsetOfRow, refresh, expectScrollEventAt],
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
      if (element.scrollTop !== before) {
        expectScrollEventAt(element.scrollTop);
      }
    } else {
      viewDisplaced.current = false;
    }
  }, [scroller, elements, bringAnchorBack, expectScrollEventAt]);

  const trackExtent = useCallback((): void => {
    const element = scroller.current;
    if (element === null) {
      return;
    }
    const { scrollHeight, scrollTop, clientHeight } = element;
    const before = extent.current;
    extent.current = { height: scrollHeight, top: scrollTop };
    if (following()) {
      return;
    }
    const pushedUp = scrollHeight < before.height && scrollTop < before.top;
    if (pushedUp) {
      expectScrollEventAt(scrollTop);
      viewDisplaced.current = true;
    } else if (scrollHeight > before.height && !viewDisplaced.current) {
      pinned.current = scrollHeight - scrollTop - clientHeight < pinThreshold;
    }
  }, [scroller, following, pinned, expectScrollEventAt]);

  const readerScrolled = useCallback(
    (element: HTMLElement): void => {
      const now = performance.now();
      const ours = ownTops.current.some(
        ({ top, at }) => top === element.scrollTop && now - at < ownScrollWindowMs,
      );
      const topBefore = extent.current.top;
      extent.current = { height: element.scrollHeight, top: element.scrollTop };
      if (ours) {
        return;
      }
      viewDisplaced.current = false;
      if (element.scrollHeight - element.scrollTop - element.clientHeight < pinThreshold) {
        pinned.current = true;
      } else if (element.scrollTop < topBefore) {
        pinned.current = false;
      }
      noteAnchor();
    },
    [pinned, noteAnchor],
  );

  const readerScrolledUnseen = useCallback((): boolean => {
    const element = scroller.current;
    if (element === null) {
      return false;
    }
    const gap = element.scrollHeight - element.scrollTop - element.clientHeight;
    if (gap < pinThreshold || element.scrollTop >= extent.current.top) {
      return false;
    }
    readerScrolled(element);
    return true;
  }, [scroller, readerScrolled]);

  return { noteAnchor, holdAnchor, trackExtent, readerScrolled, readerScrolledUnseen };
};
