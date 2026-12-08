/*
 * The Editor tab's project rail hides behind a folder tab that can be dragged up and down. This is
 * the tab's arithmetic and what is remembered of it: no React, so the limits are tested alone.
 */

/** The tab's height in px: the drag range is measured for a tab this tall. */
export const TAB_HEIGHT = 48;
/** The gap the tab keeps from the strips above it and from the window's foot, in px. */
export const EDGE_GAP = 8;
/** A press that moves less than this is a click; 4 px or more is a drag, which never toggles. */
export const DRAG_SLOP = 4;
/** One arrow key press moves the focused tab this far; with Shift, `KEY_STEP_BIG`. */
export const KEY_STEP = 16;
export const KEY_STEP_BIG = 64;

/** The highest and lowest `top` the tab may take inside its container, in px. */
export interface TabRange {
  readonly min: number;
  readonly max: number;
}

/** What the browser remembers for the Editor tab, across projects. */
export interface RailPrefs {
  readonly open: boolean;
  /** Where the tab sits in its range: 0 is the top limit, 1 the bottom one. */
  readonly fraction: number;
}

/** Closed, in the middle of the range. */
export const defaultRailPrefs: RailPrefs = { open: false, fraction: 0.5 };

const storageKey = 'editorRail';

const clamp = (value: number, low: number, high: number): number =>
  Math.min(high, Math.max(low, value));

/**
 * The range the tab moves in: from `gap` below the strips (`stripsBottom`, in the container's own
 * coordinates) to `gap` above the container's foot. A container too short for the tab pins it to
 * the top limit. O(1).
 */
export const tabRange = (stripsBottom: number, containerHeight: number): TabRange => {
  const min = stripsBottom + EDGE_GAP;
  return { min, max: Math.max(min, containerHeight - EDGE_GAP - TAB_HEIGHT) };
};

/** The `top` a fraction of the range stands for. O(1). */
export const topFromFraction = (fraction: number, range: TabRange): number =>
  range.min + clamp(fraction, 0, 1) * (range.max - range.min);

/** The fraction a `top` stands for, held to 0..1; 0.5 when the range has no room to move. O(1). */
export const fractionFromTop = (top: number, range: TabRange): number =>
  range.max === range.min ? 0.5 : clamp((top - range.min) / (range.max - range.min), 0, 1);

/** `top` held inside the range: what a drag or a key press may reach. O(1). */
export const clampTop = (top: number, range: TabRange): number => clamp(top, range.min, range.max);

/**
 * Where a key sends the focused tab: ↑ ↓ move it `KEY_STEP` (Shift: `KEY_STEP_BIG`), Home and End
 * go to the limits. Any other key answers null. O(1).
 */
export const topAfterKey = (
  key: string,
  shift: boolean,
  top: number,
  range: TabRange,
): number | null => {
  const step = shift ? KEY_STEP_BIG : KEY_STEP;
  switch (key) {
    case 'ArrowUp':
      return clampTop(top - step, range);
    case 'ArrowDown':
      return clampTop(top + step, range);
    case 'Home':
      return range.min;
    case 'End':
      return range.max;
    default:
      return null;
  }
};

/** The tab's accessible name: what pressing it does, and how many projects need the user. */
export const tabLabel = (open: boolean, needYou: number): string => {
  if (open) {
    return 'Hide projects';
  }
  if (needYou === 0) {
    return 'Show projects';
  }
  return `Show projects · ${needYou} ${needYou === 1 ? 'project needs' : 'projects need'} you`;
};

/** What this browser last kept; missing, unreadable or malformed storage gives the defaults. */
export const readRailPrefs = (): RailPrefs => {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(storageKey) ?? 'null');
    if (typeof stored !== 'object' || stored === null) {
      return defaultRailPrefs;
    }
    const { open, fraction } = stored as Record<string, unknown>;
    return {
      open: typeof open === 'boolean' ? open : defaultRailPrefs.open,
      fraction:
        typeof fraction === 'number' && fraction >= 0 && fraction <= 1
          ? fraction
          : defaultRailPrefs.fraction,
    };
  } catch {
    return defaultRailPrefs;
  }
};

/** Remembers the prefs in this browser; storage that refuses only means they are not kept. */
export const writeRailPrefs = (prefs: RailPrefs): void => {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(prefs));
  } catch {
    // kept for this page only
  }
};
