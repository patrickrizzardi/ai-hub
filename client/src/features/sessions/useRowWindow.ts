import type { RefCallback, RefObject, UIEvent } from 'react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { RowRange } from './logic/window';
import { heightBetween, sameRange, windowRange } from './logic/window';
import { pinThreshold, useEndTracking } from './useEndTracking';
import type { EndTracking } from './useEndTracking';

/** The view's height until the scroller has been measured. */
const defaultViewport = 800;

/** A measured height moves the layout only when it differs by at least this many pixels. */
const heightNoise = 0.5;

interface RowWindowInput {
  /** The key of every row of the chat, top to bottom. */
  readonly keys: ReadonlyArray<string>;
  /** What row `index` is likely to take before it has been drawn. */
  readonly estimate: (index: number) => number;
  /** Whatever is drawn below the rows: when it changes there is new content at the end to follow. */
  readonly foot: unknown;
  readonly followsEnd: boolean;
  readonly sent: ReadonlyArray<string>;
  readonly countKeys: ReadonlyArray<string>;
}

export interface RowWindow {
  /** Goes on the element that scrolls. */
  readonly scroller: RefObject<HTMLDivElement | null>;
  /** Goes on the element holding the rows and the two blocks that stand in for the rest. */
  readonly list: RefObject<HTMLDivElement | null>;
  readonly onScroll: (event: UIEvent<HTMLDivElement>) => void;
  /** Goes on each row's element, which it measures. It carries the row's key as `data-row-key`. */
  readonly measure: RefCallback<HTMLDivElement>;
  /** The rows to draw. */
  readonly range: RowRange;
  /** Height of the block standing in for the rows above `range`, and for those below it. */
  readonly before: number;
  readonly after: number;
  /**
   * Scrolls to the row with `key`, drawing it if the window had left it out, centres it and
   * flashes it; false when no row has that key.
   */
  readonly reveal: (key: string) => boolean;
  readonly end: EndTracking['end'];
  readonly jumpToEnd: () => void;
}

/** How long a revealed row's flash lasts. */
const flashMs = 1_400;

/**
 * Every row's height: as measured when it has been drawn, else as estimated. An estimate is kept
 * for the row's key, since a row nobody has drawn does not change and estimating reads its text.
 */
const sizesOf = (
  keys: ReadonlyArray<string>,
  estimate: (index: number) => number,
  measured: ReadonlyMap<string, number>,
  guessed: Map<string, number>,
): Array<number> =>
  keys.map((key, index) => {
    const known = measured.get(key) ?? guessed.get(key);
    if (known !== undefined) {
      return known;
    }
    const guess = estimate(index);
    guessed.set(key, guess);
    return guess;
  });

const clamp = (range: RowRange, count: number): RowRange => {
  const end = Math.min(range.end, count);
  return { start: Math.min(range.start, end), end };
};

/**
 * Keeps a long chat's DOM to a fixed number of rows (`maxMountedRows`) wherever the reader is.
 * Rows the window leaves are replaced by two blocks as tall as they were last measured (as tall as
 * estimated before a row has ever been drawn), so the scrollbar and the content below keep their
 * places. The view stays put while that happens: the first row in view is remembered with its
 * distance from the top edge, and any layout change above it (an estimate becoming a measurement, a
 * row above resizing) is cancelled out by moving the scroll position the same amount. At the end of
 * the chat the view follows new content of the owner's own turn; scrolled up, or at the end of
 * another's, it is left alone.
 */
export const useRowWindow = ({
  keys,
  estimate,
  foot,
  followsEnd,
  sent,
  countKeys,
}: RowWindowInput): RowWindow => {
  const scroller = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const measured = useRef(new Map<string, number>());
  const guessed = useRef(new Map<string, number>());
  const elements = useRef(new Map<string, HTMLElement>());
  const observer = useRef<ResizeObserver | null>(null);
  const pinned = useRef(true);
  const anchor = useRef<{ readonly key: string; readonly offset: number } | null>(null);
  const latest = useRef({ keys, estimate });
  const followed = useRef({ keys, foot });
  // new content is being followed until the window it needs is in the page and still
  const settling = useRef(true);
  const committed = useRef<RowRange>({ start: 0, end: 0 });
  const followable = useRef(followsEnd);
  const landing = useRef(true);
  const sentBefore = useRef<ReadonlySet<string> | null>(null);
  const { end, reportEnd, jumpToEnd } = useEndTracking(scroller, pinned, countKeys);

  const sizes = sizesOf(keys, estimate, measured.current, guessed.current);
  const [range, setRange] = useState<RowRange>(() =>
    windowRange(
      sizes,
      Math.max(0, heightBetween(sizes, 0, sizes.length) - defaultViewport),
      defaultViewport,
    ),
  );

  const following = useCallback(
    (): boolean => pinned.current && (followable.current || landing.current),
    [],
  );

  /** Where the view is, in the terms `windowRange` takes: every row's height, and the view's top edge and height. */
  const viewNow = useCallback((): {
    heights: Array<number>;
    top: number;
    viewport: number;
  } | null => {
    const element = scroller.current;
    if (element === null) {
      return null;
    }
    const heights = sizesOf(
      latest.current.keys,
      latest.current.estimate,
      measured.current,
      guessed.current,
    );
    const viewport = element.clientHeight > 0 ? element.clientHeight : defaultViewport;
    if (following()) {
      return {
        heights,
        top: Math.max(0, heightBetween(heights, 0, heights.length) - viewport),
        viewport,
      };
    }
    const listTop = list.current?.getBoundingClientRect().top ?? 0;
    const above = listTop - element.getBoundingClientRect().top + element.scrollTop;
    return { heights, top: element.scrollTop - above, viewport };
  }, [following]);

  /**
   * Reads the height of every row in the page now, so a window worked out right after a render
   * counts the rows that render added at their real height and not at their estimate.
   */
  const measureDrawn = useCallback((): void => {
    for (const [key, element] of elements.current) {
      measured.current.set(key, element.getBoundingClientRect().height);
    }
  }, []);

  /** Works out the rows the view needs now: the end of the chat when pinned, else where it is scrolled. */
  const refresh = useCallback((): void => {
    measureDrawn();
    const view = viewNow();
    if (view === null) {
      return;
    }
    const next = windowRange(view.heights, view.top, view.viewport, committed.current);
    if (sameRange(next, committed.current)) {
      settling.current = false;
      if (latest.current.keys.length > 0) {
        landing.current = false;
      }
    } else {
      setRange(next);
    }
  }, [measureDrawn, viewNow]);

  /** Remembers the first row in view and how far below the top edge it sits. */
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
  }, []);

  /** Moves the scroll position back so the remembered row is where it was. */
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
  }, []);

  const follow = useCallback((): void => {
    const element = scroller.current;
    if (element === null) {
      return;
    }
    if (following()) {
      element.scrollTop = element.scrollHeight;
    } else {
      holdAnchor();
    }
  }, [holdAnchor, following]);

  const onResize = useCallback(
    (resized: ReadonlyArray<ResizeObserverEntry>): void => {
      let moved = false;
      let viewportResized = false;
      for (const { target } of resized) {
        if (target === scroller.current) {
          moved = true;
          viewportResized = true;
          continue;
        }
        const key = (target as HTMLElement).dataset['rowKey'];
        if (key === undefined) {
          continue;
        }
        const { height } = target.getBoundingClientRect();
        const known = measured.current.get(key);
        if (known === undefined || Math.abs(known - height) >= heightNoise) {
          measured.current.set(key, height);
          moved = true;
        }
      }
      if (moved) {
        if (viewportResized && pinned.current && scroller.current !== null) {
          scroller.current.scrollTop = scroller.current.scrollHeight;
          noteAnchor();
        } else {
          holdAnchor();
        }
        refresh();
      }
    },
    [holdAnchor, noteAnchor, refresh],
  );

  const observe = useCallback(
    (element: Element): void => {
      observer.current ??= new ResizeObserver((resized) => onResize(resized));
      observer.current.observe(element);
    },
    [onResize],
  );

  const measure = useCallback<RefCallback<HTMLDivElement>>(
    (element) => {
      if (element === null) {
        return undefined;
      }
      const key = element.dataset['rowKey'] ?? '';
      elements.current.set(key, element);
      observe(element);
      return (): void => {
        if (elements.current.get(key) === element) {
          elements.current.delete(key);
        }
        observer.current?.unobserve(element);
      };
    },
    [observe],
  );

  const onScroll = useCallback(
    (event: UIEvent<HTMLDivElement>): void => {
      const element = event.currentTarget;
      pinned.current =
        element.scrollHeight - element.scrollTop - element.clientHeight < pinThreshold;
      noteAnchor();
      refresh();
      reportEnd();
    },
    [noteAnchor, refresh, reportEnd],
  );

  // the pane resizing changes how many rows the view needs
  useLayoutEffect((): (() => void) => {
    const element = scroller.current;
    if (element !== null) {
      observe(element);
    }
    return () => {
      if (element !== null) {
        observer.current?.unobserve(element);
      }
    };
  }, [observe]);
  useEffect(
    (): (() => void) => () => {
      observer.current?.disconnect();
      observer.current = null;
    },
    [],
  );

  // new content at the end is followed while the window settles; scrolled up, the view holds its place
  useLayoutEffect((): void => {
    latest.current = { keys, estimate };
    followable.current = followsEnd;
    const fresh =
      sentBefore.current === null ? [] : sent.filter((key) => !sentBefore.current?.has(key));
    sentBefore.current = new Set(sent);
    if (fresh.length > 0) {
      pinned.current = true;
      followable.current = true;
      settling.current = true;
    }
    if (followed.current.keys !== keys || followed.current.foot !== foot) {
      followed.current = { keys, foot };
      settling.current = true;
    }
    if (settling.current || !following()) {
      follow();
    }
    reportEnd();
  });
  // the rows that changed, or the window that was drawn, can move the window
  useLayoutEffect((): void => {
    latest.current = { keys, estimate };
    committed.current = range;
    refresh();
  }, [keys, estimate, range, refresh]);

  // a row asked for by `reveal`, centred once the window has drawn it
  const revealing = useRef<string | null>(null);
  /** Centres and flashes the row `reveal` asked for, if it is in the page yet. */
  const finishReveal = useCallback((): void => {
    const key = revealing.current;
    const row = key === null ? undefined : elements.current.get(key);
    if (row === undefined) {
      return;
    }
    revealing.current = null;
    row.scrollIntoView({ block: 'center' });
    noteAnchor();
    row.dataset['flash'] = 'true';
    setTimeout(() => {
      delete row.dataset['flash'];
    }, flashMs);
  }, [noteAnchor]);
  const reveal = useCallback(
    (key: string): boolean => {
      const element = scroller.current;
      const index = latest.current.keys.indexOf(key);
      if (element === null || index === -1) {
        return false;
      }
      pinned.current = false;
      const heights = sizesOf(
        latest.current.keys,
        latest.current.estimate,
        measured.current,
        guessed.current,
      );
      const listTop = list.current?.getBoundingClientRect().top ?? 0;
      const above = listTop - element.getBoundingClientRect().top + element.scrollTop;
      const viewport = element.clientHeight > 0 ? element.clientHeight : defaultViewport;
      element.scrollTop = Math.max(0, above + heightBetween(heights, 0, index) - viewport / 3);
      revealing.current = key;
      noteAnchor();
      refresh();
      // a row already in the page needs no render to be found; one the window must draw first is
      // finished by the layout effect below, after that render
      finishReveal();
      return true;
    },
    [noteAnchor, refresh, finishReveal],
  );
  useLayoutEffect(finishReveal);

  const shown = clamp(range, keys.length);
  return {
    end,
    jumpToEnd,
    reveal,
    scroller,
    list,
    onScroll,
    measure,
    range: shown,
    before: heightBetween(sizes, 0, shown.start),
    after: heightBetween(sizes, shown.end, sizes.length),
  };
};
