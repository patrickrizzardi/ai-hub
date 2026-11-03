import { clamp } from './clamp';

/*
 * The arithmetic behind a splitter (components/ui/Splitter.tsx): one pane's size in pixels, moved
 * by a drag or a key and held between its limits. Pure, so the limits are tested apart from any
 * layout.
 */

/** The sizes the pane may take, in pixels. `max` below `min` means there is no room to spare. */
export interface SplitLimits {
  readonly min: number;
  readonly max: number;
}

/**
 * How the splitter sits and which way its pane grows. `horizontal` is a bar between a pane above
 * and one below (the ARIA orientation of the bar itself), `vertical` a bar between left and right.
 * `forward` grows the pane as the bar moves down or right (the pane is above or left of it),
 * `backward` as it moves up or left.
 */
export interface SplitSpec {
  readonly orientation: 'horizontal' | 'vertical';
  readonly grows: 'forward' | 'backward';
  readonly limits: SplitLimits;
  /** What one arrow-key press moves, in pixels. */
  readonly step: number;
}

/** `size` held between the limits, in whole pixels; with no room to spare the minimum wins. */
export const clampSplit = (size: number, { min, max }: SplitLimits): number =>
  Math.round(clamp(size, min, Math.max(min, max)));

const arrows = {
  horizontal: ['ArrowUp', 'ArrowDown'],
  vertical: ['ArrowLeft', 'ArrowRight'],
} as const;

/**
 * The size a key press moves the pane to, or null for a key the splitter leaves alone (an arrow
 * across its axis included). Home and End go to the smallest and largest size allowed.
 */
export const keySplit = (key: string, size: number, spec: SplitSpec): number | null => {
  if (key === 'Home') {
    return clampSplit(spec.limits.min, spec.limits);
  }
  if (key === 'End') {
    return clampSplit(spec.limits.max, spec.limits);
  }
  const index = (arrows[spec.orientation] as ReadonlyArray<string>).indexOf(key);
  if (index === -1) {
    return null;
  }
  const toward = index === 1 ? 1 : -1;
  const sign = spec.grows === 'forward' ? 1 : -1;
  return clampSplit(size + toward * sign * spec.step, spec.limits);
};

/** The size a drag reaches: the size it started at, moved by how far the pointer travelled. */
export const dragSplit = (start: number, moved: number, spec: SplitSpec): number =>
  clampSplit(start + (spec.grows === 'forward' ? moved : -moved), spec.limits);
