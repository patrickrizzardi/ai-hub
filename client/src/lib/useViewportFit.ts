import type { CSSProperties, RefObject } from 'react';
import { useLayoutEffect, useState } from 'react';

import { clamp } from './clamp';

/** Room left between a list and the edge it opens toward. */
const EDGE_MARGIN_PX = 8;

/** A list stays usable when the room is tight: it scrolls inside this height at the least. */
const MIN_LIST_HEIGHT_PX = 96;

interface VerticalBounds {
  readonly top: number;
  readonly bottom: number;
}

/**
 * The part of the window the anchor's list can be seen in: the window, cut down by every ancestor
 * that clips (overflow other than visible), since a list inside a clipping pane is cut at the
 * pane's edge even where the window has room. O(depth) time.
 */
const visibleBounds = (anchor: HTMLElement): VerticalBounds => {
  let top = 0;
  let bottom = window.innerHeight;
  for (let node = anchor.parentElement; node !== null; node = node.parentElement) {
    if (getComputedStyle(node).overflowY !== 'visible') {
      const rect = node.getBoundingClientRect();
      top = Math.max(top, rect.top);
      bottom = Math.min(bottom, rect.bottom);
    }
  }
  return { top, bottom };
};

/**
 * Where a list that is absolutely positioned inside `anchor` (which must be `relative`) goes so it
 * stays inside the window and the panes that clip it: under the anchor, or over it when the window has more room above, with
 * its height capped to that room (at least 96px) so the list scrolls inside instead of running
 * off the screen.
 * The side is chosen when the list opens (and on a resize or scroll), not as its rows change, so
 * typing into a filter does not make it jump. Spread the result as the list's `style`; the list
 * itself needs `overflow-auto`. Empty until measured, and in a test, which has no layout.
 *
 * O(depth of the anchor in the page) time per measure, O(1) memory; measures on open, resize and any scroll while `open`.
 */
export const useViewportFit = (
  anchor: RefObject<HTMLElement | null>,
  list: RefObject<HTMLElement | null>,
  open: boolean,
  {
    gap = 4,
    cap = Infinity,
  }: {
    /** Distance in px between the anchor's edge and the list. */
    readonly gap?: number;
    /** The tallest the list may be in px even when the window has more room. */
    readonly cap?: number;
  } = {},
): CSSProperties => {
  const [above, setAbove] = useState(false);
  const [maxHeight, setMaxHeight] = useState<number | undefined>(undefined);

  useLayoutEffect(() => {
    const anchorNode = anchor.current;
    if (!open || anchorNode === null) {
      return undefined;
    }
    const measure = (): void => {
      const rect = anchorNode.getBoundingClientRect();
      const bounds = visibleBounds(anchorNode);
      const roomBelow = bounds.bottom - rect.bottom - gap - EDGE_MARGIN_PX;
      const roomAbove = rect.top - bounds.top - gap - EDGE_MARGIN_PX;
      // scrollHeight is the list's natural height whatever maxHeight caps it to
      const natural = Math.min(list.current?.scrollHeight ?? 0, cap);
      const goesAbove = roomBelow < natural && roomAbove > roomBelow;
      setAbove(goesAbove);
      const room = goesAbove ? roomAbove : roomBelow;
      setMaxHeight(Math.floor(clamp(room, MIN_LIST_HEIGHT_PX, cap)));
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return (): void => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [anchor, list, open, gap, cap]);

  const edge = `calc(100% + ${gap}px)`;
  return {
    ...(above ? { bottom: edge } : { top: edge }),
    ...(maxHeight === undefined ? {} : { maxHeight }),
  };
};
