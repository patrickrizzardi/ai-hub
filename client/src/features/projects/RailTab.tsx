import type { KeyboardEvent, PointerEvent, ReactElement } from 'react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { cx } from '@/lib/cx';

import type { TabRange } from './railPlacement';
import type { EditorRail } from './useEditorRail';
import {
  clampTop,
  DRAG_SLOP,
  fractionFromTop,
  tabLabel,
  tabRange,
  topAfterKey,
  topFromFraction,
} from './railPlacement';

/** The element that ends the strips; the tab keeps a gap below the one marked with it. */
export const RAIL_LIMIT_ATTRIBUTE = 'data-rail-limit';

/** Where the tab's top limit sits when no strips are on screen: the compact header's 40px row. */
const HEADER_BOTTOM = 40;

/** The id the tab's `aria-controls` names; the rail carries it. */
export const RAIL_ID = 'project-rail';

const measure = (tab: HTMLElement): TabRange => {
  const container = tab.offsetParent;
  if (!(container instanceof HTMLElement)) {
    return tabRange(HEADER_BOTTOM, 0);
  }
  const box = container.getBoundingClientRect();
  const strips = container.querySelector(`[${RAIL_LIMIT_ATTRIBUTE}]`);
  const stripsBottom =
    strips === null ? HEADER_BOTTOM : strips.getBoundingClientRect().bottom - box.top;
  return tabRange(stripsBottom, box.height);
};

interface Press {
  readonly startY: number;
  readonly startTop: number;
  dragging: boolean;
  cancelled: boolean;
}

const sameRange = (left: TabRange, right: TabRange): boolean =>
  left.min === right.min && left.max === right.max;

/** A thin double chevron, pointing right to open the rail and left to close it. */
const Chevrons = ({ open }: { readonly open: boolean }): ReactElement => (
  <svg
    width="10"
    height="10"
    viewBox="0 0 10 10"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path
      d={
        open ? 'M8.5 1.5L5 5l3.5 3.5M5 1.5L1.5 5 5 8.5' : 'M1.5 1.5L5 5l-3.5 3.5M5 1.5L8.5 5 5 8.5'
      }
    />
  </svg>
);

interface RailTabProps {
  readonly open: boolean;
  /** Where the tab sits in its range, 0 (top limit) to 1 (bottom limit). */
  readonly fraction: number;
  /** Projects waiting on the user: the closed tab carries them as an amber badge. */
  readonly needYou: number;
  readonly onToggle: () => void;
  /** The tab was moved: a drag released, or a key pressed. */
  readonly onMove: (fraction: number) => void;
}

/**
 * The folder tab that opens and closes the project rail on the Editor tab. It is absolutely
 * positioned in the nearest positioned ancestor, flush on that container's left edge when closed
 * and growing out of the open rail's right edge. A press released within `DRAG_SLOP` toggles; a
 * longer press drags it vertically, 1:1, and never toggles; Esc puts it back. When focused, ↑ ↓
 * move it, Home and End send it to the limits. O(1) per event.
 */
export const RailTab = ({
  open,
  fraction,
  needYou,
  onToggle,
  onMove,
}: RailTabProps): ReactElement => {
  const tab = useRef<HTMLButtonElement>(null);
  const press = useRef<Press | null>(null);
  const clickIsDragEnd = useRef(false);
  const [range, setRange] = useState<TabRange>(tabRange(HEADER_BOTTOM, 0));
  const [dragTop, setDragTop] = useState<number | null>(null);

  // the strips and the window change height without this component rendering: look again on
  // every render and whenever the container resizes
  useLayoutEffect(() => {
    if (tab.current === null) {
      return undefined;
    }
    const remeasure = (): void => {
      if (tab.current !== null) {
        const next = measure(tab.current);
        setRange((current) => (sameRange(current, next) ? current : next));
      }
    };
    remeasure();
    const container = tab.current.offsetParent;
    if (container === null || typeof ResizeObserver === 'undefined') {
      return undefined;
    }
    const watcher = new ResizeObserver(remeasure);
    watcher.observe(container);
    return (): void => watcher.disconnect();
  });

  const cancelDrag = (): void => {
    if (press.current !== null) {
      press.current.cancelled = true;
    }
    setDragTop(null);
  };
  useEffect(() => {
    if (dragTop === null) {
      return undefined;
    }
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') {
        cancelDrag();
      }
    };
    window.addEventListener('keydown', onKey);
    return (): void => window.removeEventListener('keydown', onKey);
    // the listener lives only while a drag does; cancelDrag reads refs and a setter
  }, [dragTop === null]);

  const onPointerDown = (event: PointerEvent<HTMLButtonElement>): void => {
    if (event.button !== 0 || tab.current === null) {
      return;
    }
    const fresh = measure(tab.current);
    setRange(fresh);
    clickIsDragEnd.current = false;
    press.current = {
      startY: event.clientY,
      startTop: topFromFraction(fraction, fresh),
      dragging: false,
      cancelled: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent<HTMLButtonElement>): void => {
    const { current } = press;
    if (current === null || current.cancelled) {
      return;
    }
    const moved = event.clientY - current.startY;
    if (!current.dragging && Math.abs(moved) < DRAG_SLOP) {
      return;
    }
    current.dragging = true;
    setDragTop(clampTop(current.startTop + moved, range));
  };
  const onPointerUp = (event: PointerEvent<HTMLButtonElement>): void => {
    const { current } = press;
    press.current = null;
    if (current === null) {
      return;
    }
    if (current.dragging) {
      clickIsDragEnd.current = true;
      if (!current.cancelled) {
        onMove(
          fractionFromTop(
            clampTop(current.startTop + event.clientY - current.startY, range),
            range,
          ),
        );
      }
    }
    setDragTop(null);
  };
  const onClick = (): void => {
    if (clickIsDragEnd.current) {
      clickIsDragEnd.current = false;
      return;
    }
    onToggle();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (tab.current === null) {
      return;
    }
    const fresh = measure(tab.current);
    const next = topAfterKey(event.key, event.shiftKey, topFromFraction(fraction, fresh), fresh);
    if (next !== null) {
      event.preventDefault();
      onMove(fractionFromTop(next, fresh));
    }
  };

  const label = tabLabel(open, needYou);
  return (
    <button
      ref={tab}
      type="button"
      aria-expanded={open}
      aria-controls={RAIL_ID}
      aria-label={label}
      title={label}
      style={{ top: dragTop ?? topFromFraction(fraction, range) }}
      className={cx(
        'absolute z-20 grid h-12 w-5 touch-none place-items-center rounded-r-[6px] border border-l-0 bg-rail p-0 text-prose',
        dragTop === null ? 'cursor-pointer border-line-solid' : 'cursor-grabbing border-acc',
        open ? 'left-[247px] max-[1360px]:left-[231px]' : 'left-0',
      )}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={cancelDrag}
      onClick={onClick}
      onKeyDown={onKeyDown}
    >
      <Chevrons open={open} />
      {!open && needYou > 0 ? (
        <span
          aria-hidden="true"
          className="absolute -top-1.5 -right-2 h-[13px] rounded-[2px] bg-warn px-0.5 font-mono text-[9.5px] leading-[13px] font-semibold text-on-warn"
        >
          !{needYou}
        </span>
      ) : null}
    </button>
  );
};

/** The tab for the page's rail, when it has one: `needYou` is the projects waiting on the user. */
export const RailToggle = ({
  rail,
  needYou,
}: {
  readonly rail: EditorRail;
  readonly needYou: number;
}): ReactElement | null =>
  rail.tabbed ? (
    <RailTab
      open={rail.open}
      fraction={rail.fraction}
      needYou={needYou}
      onToggle={rail.toggle}
      onMove={rail.move}
    />
  ) : null;
