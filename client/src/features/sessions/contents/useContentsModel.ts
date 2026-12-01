import type { RefObject } from 'react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { Row } from '../logic/rows';
import type { ContentsPoint, HeadingCache } from './points';
import { contentsPoints, minPoints, samePoints } from './points';

/** Where the reader is "reading", as a share of the chat view's height from its top edge. */
const readingLine = 1 / 3;

/** A jump puts its target this far above the reading line, so the target counts as the current point. */
const landAbove = 2;

/** After a jump, the entry that was clicked stays current for this long, whatever the scroll reports. */
const holdMs = 700;

/** A jump waits this long for the row it asked for to be drawn, then gives up aligning. */
const alignWaitMs = 1_500;

/** The reading position, as a store the outline and the menu read, so a scroll re-renders only them. */
interface CurrentStore {
  readonly subscribe: (listener: () => void) => () => void;
  /** The key of the point the reader is at, or null before the first point. */
  readonly get: () => string | null;
}

export interface ContentsModel {
  /** At least `minPoints`, top to bottom. */
  readonly points: ReadonlyArray<ContentsPoint>;
  /** Scrolls the chat to a point and flashes its row. */
  readonly jump: (point: ContentsPoint) => void;
  readonly current: CurrentStore;
}

interface ContentsModelInput {
  readonly rows: ReadonlyArray<Row>;
  /** The element the chat scrolls in. */
  readonly scroller: RefObject<HTMLDivElement | null>;
  /** The chat window's own jump: draws the row, centres it and flashes it; false for an unknown key. */
  readonly reveal: (key: string) => boolean;
  /**
   * Told the model whenever its points change, and null when there is none (or the chat is gone).
   * Absent for a chat that shows no table of contents, which then does none of the work.
   */
  readonly onContents: ((model: ContentsModel | null) => void) | undefined;
}

const noPoints: ReadonlyArray<ContentsPoint> = [];

const createCurrentStore = (): CurrentStore & { set: (key: string | null) => void } => {
  let key: string | null = null;
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return (): void => {
        listeners.delete(listener);
      };
    },
    get: () => key,
    set: (next) => {
      if (next !== key) {
        key = next;
        listeners.forEach((listener) => listener());
      }
    },
  };
};

const drawnRows = (scroller: HTMLElement): Array<HTMLElement> => [
  ...scroller.querySelectorAll<HTMLElement>('[data-row-key]'),
];

/** The element a point is, inside its drawn row: its heading, or the row for one of your messages. */
const targetOf = (row: HTMLElement, ordinal: number | null): HTMLElement => {
  if (ordinal === null) {
    return row;
  }
  // `headingsOf` counts only headings of the page, so a heading the markdown draws inside a quote
  // or a list item is not one of the row's ordinals
  const pageHeadings = [...row.querySelectorAll<HTMLElement>('h1, h2')].filter(
    (heading) => heading.closest('blockquote, li') === null,
  );
  return pageHeadings[ordinal] ?? row;
};

/**
 * The point the reader is at: the last whose top is at or above the reading line. Rows out of the
 * page cannot be measured, but they are above or below the drawn ones, so only the drawn row at the
 * line needs its headings measured.
 *
 * O(drawn rows + points) time.
 */
const pointAtLine = (
  scroller: HTMLElement,
  rows: ReadonlyArray<Row>,
  points: ReadonlyArray<ContentsPoint>,
): string | null => {
  const drawn = drawnRows(scroller);
  const firstKey = drawn[0]?.dataset['rowKey'];
  if (firstKey === undefined) {
    return null;
  }
  const area = scroller.getBoundingClientRect();
  const line =
    area.top + (scroller.clientHeight > 0 ? scroller.clientHeight : area.height) * readingLine;
  let atLine = 0;
  for (const [offset, row] of drawn.entries()) {
    if (row.getBoundingClientRect().top > line) {
      break;
    }
    atLine = offset;
  }
  const lineRow = rows.findIndex((row) => row.key === firstKey) + atLine;
  const lineElement = drawn[atLine];
  let current: string | null = null;
  for (const point of points) {
    if (point.rowIndex > lineRow) {
      break;
    }
    const above =
      point.rowIndex < lineRow ||
      point.kind === 'you' ||
      (lineElement !== undefined &&
        targetOf(lineElement, point.ordinal).getBoundingClientRect().top <= line);
    if (above) {
      current = point.key;
    }
  }
  return current;
};

/**
 * The session's table of contents for the components that show it: the points read out of the
 * chat's rows, where the reader is among them, and a jump. It publishes the model through
 * `onContents`, so the page can put the outline and the menu where it likes.
 *
 * Each live delta rereads only the rows whose text changed; the reading position is worked out at
 * most once a frame while scrolling, from the rows in the page.
 */
export const useContentsModel = ({
  rows,
  scroller,
  reveal,
  onContents,
}: ContentsModelInput): void => {
  const headings = useRef<HeadingCache>(new Map());
  const enabled = onContents !== undefined;
  const computed = useMemo(
    () => (enabled ? contentsPoints(rows, headings.current) : noPoints),
    [rows, enabled],
  );
  const previous = useRef(computed);
  const points = samePoints(previous.current, computed) ? previous.current : computed;
  useLayoutEffect(() => {
    previous.current = points;
  });

  const [current] = useState(createCurrentStore);
  const latest = useRef({ rows, points });
  const held = useRef<{ readonly key: string; readonly until: number } | null>(null);

  const update = useCallback((): void => {
    const element = scroller.current;
    if (element === null) {
      return;
    }
    if (held.current !== null && Date.now() < held.current.until) {
      return;
    }
    held.current = null;
    current.set(pointAtLine(element, latest.current.rows, latest.current.points));
  }, [scroller, current]);

  // at most once a frame while scrolling
  useEffect(() => {
    const element = scroller.current;
    if (element === null || !enabled) {
      return undefined;
    }
    let frame = 0;
    const onScroll = (): void => {
      if (frame === 0) {
        frame = requestAnimationFrame(() => {
          frame = 0;
          update();
        });
      }
    };
    element.addEventListener('scroll', onScroll, { passive: true });
    return (): void => {
      element.removeEventListener('scroll', onScroll);
      cancelAnimationFrame(frame);
    };
  }, [scroller, update, enabled]);

  // new rows move the reading position too (the chat follows its end while it streams)
  useEffect(() => {
    latest.current = { rows, points };
    if (enabled) {
      // a chat with no table of contents must not measure its rows on every live delta
      update();
    }
  }, [rows, points, update, enabled]);

  // a heading deep in a row is brought to the reading line once its row is in the page
  const aligning = useRef<{ readonly rowKey: string; readonly ordinal: number | null } | null>(
    null,
  );
  const alignTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const align = useCallback((): void => {
    const element = scroller.current;
    const wanted = aligning.current;
    if (element === null || wanted === null) {
      return;
    }
    const row = drawnRows(element).find(
      (candidate) => candidate.dataset['rowKey'] === wanted.rowKey,
    );
    if (row === undefined) {
      return;
    }
    aligning.current = null;
    const area = element.getBoundingClientRect();
    const height = element.clientHeight > 0 ? element.clientHeight : area.height;
    const { top } = targetOf(row, wanted.ordinal).getBoundingClientRect();
    element.scrollTop += top - (area.top + height * readingLine) + landAbove;
  }, [scroller]);
  useLayoutEffect(align);
  useEffect(() => (): void => clearTimeout(alignTimer.current), []);

  const jump = useCallback(
    (point: ContentsPoint): void => {
      if (!reveal(point.rowKey)) {
        return;
      }
      aligning.current = {
        rowKey: point.rowKey,
        ordinal: point.kind === 'you' ? null : point.ordinal,
      };
      clearTimeout(alignTimer.current);
      alignTimer.current = setTimeout(() => {
        aligning.current = null;
      }, alignWaitMs);
      held.current = { key: point.key, until: Date.now() + holdMs };
      current.set(point.key);
      align();
    },
    [reveal, current, align],
  );

  const model = useMemo<ContentsModel | null>(
    () => (points.length < minPoints ? null : { points, jump, current }),
    [points, jump, current],
  );
  useLayoutEffect(() => {
    onContents?.(model);
  }, [model, onContents]);
  useLayoutEffect(
    () => (): void => {
      onContents?.(null);
    },
    [onContents],
  );
};
