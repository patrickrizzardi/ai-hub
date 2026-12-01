import type { RefObject, UIEvent } from 'react';
import { useCallback, useLayoutEffect, useMemo, useState } from 'react';

import { heightBetween, sameRange, windowRange } from '../logic/window';
import type { RowRange } from '../logic/window';

/** The list's height until it has been measured, and in a test, which has no layout. */
const defaultViewport = 400;

export interface ListWindow {
  readonly onScroll: (event: UIEvent<HTMLElement>) => void;
  /** The rows to draw. */
  readonly range: RowRange;
  /** Height of the block standing in for the rows above `range`, and for those below it. */
  readonly before: number;
  readonly after: number;
  /** Scrolls the list so the row at `index` is centred, or only just in view with `nearest`. */
  readonly scrollToIndex: (index: number, align?: 'center' | 'nearest') => void;
}

/**
 * Keeps a long list of rows with known heights to a bounded number in the page (the chat's own
 * `windowRange`), standing in for the rest with two blocks. The rows' heights are fixed by the
 * caller, so there is nothing to measure.
 *
 * O(rows) time per scroll, O(rows) memory.
 */
export const useListWindow = (
  sizes: ReadonlyArray<number>,
  scroller: RefObject<HTMLElement | null>,
): ListWindow => {
  const [top, setTop] = useState(0);
  const [viewport, setViewport] = useState(defaultViewport);
  const range = useMemo(() => windowRange(sizes, top, viewport), [sizes, top, viewport]);
  const total = heightBetween(sizes, 0, sizes.length);

  // the list's own height, before paint, so the first screenful is drawn
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element !== null && element.clientHeight > 0) {
      setViewport(element.clientHeight);
    }
  }, [scroller, sizes]);

  const onScroll = useCallback((event: UIEvent<HTMLElement>): void => {
    setTop(event.currentTarget.scrollTop);
    if (event.currentTarget.clientHeight > 0) {
      setViewport(event.currentTarget.clientHeight);
    }
  }, []);

  const scrollToIndex = useCallback(
    (index: number, align: 'center' | 'nearest' = 'center'): void => {
      const element = scroller.current;
      if (element === null) {
        return;
      }
      const height = element.clientHeight > 0 ? element.clientHeight : defaultViewport;
      const size = sizes[index] ?? 0;
      const rowTop = heightBetween(sizes, 0, index);
      let next = Math.max(0, rowTop - (height - size) / 2);
      if (align === 'nearest') {
        const held = element.scrollTop;
        if (rowTop >= held && rowTop + size <= held + height) {
          return;
        }
        next = rowTop < held ? rowTop : rowTop + size - height;
      }
      element.scrollTop = next;
      setTop(next);
      setViewport(height);
    },
    [scroller, sizes],
  );

  const shown = useMemo(() => {
    const held = {
      start: Math.min(range.start, sizes.length),
      end: Math.min(range.end, sizes.length),
    };
    return sameRange(held, range) ? range : held;
  }, [range, sizes.length]);
  return {
    onScroll,
    range: shown,
    before: heightBetween(sizes, 0, shown.start),
    after: total - heightBetween(sizes, 0, shown.end),
    scrollToIndex,
  };
};
