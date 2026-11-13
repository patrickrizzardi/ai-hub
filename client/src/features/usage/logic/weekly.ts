import type { TokensPerPercent } from '@shared/validation/PlanLimits';
import type { UsagePoint } from '@shared/validation/UsageStats';

import { perPercentOf } from './format';

/*
 * The header's weekly chart (docs/mockups/usage.html, weekChart): this week's cumulative use and
 * last week's, against the limit, with the line on pace to reset. The server sends tokens; with a
 * calibrated estimate they are divided by its tokens per 1% and drawn in percent of the limit.
 * While the estimate learns there is no percent to draw, so the chart keeps tokens and has no
 * limit line.
 */

/** Hours in a weekly window: the chart's x axis runs 0 to this. */
export const weekHours = 168;

export interface WeeklyChart {
  readonly unit: 'percent' | 'tokens';
  /** The top of the y axis, in `unit`. */
  readonly top: number;
  /** The y axis labels, in `unit`. */
  readonly ticks: ReadonlyArray<number>;
  /** [hour, value] points of this week, up to now. */
  readonly current: ReadonlyArray<readonly [number, number]>;
  /** [hour, value] points of the week before, hours 0 to 168. */
  readonly previous: ReadonlyArray<readonly [number, number]>;
  /** This week's last point; null before any. */
  readonly now: readonly [number, number] | null;
  /** Where use reaches by the reset at the same rate; null with nothing to project from. */
  readonly pace: number | null;
  /** Where last week ended; null with no points for it. */
  readonly lastWeek: number | null;
  /** The weekly limit, 100 in percent; null in tokens, where it is not known. */
  readonly limit: number | null;
}

const lastOf = (
  points: ReadonlyArray<readonly [number, number]>,
): readonly [number, number] | null => points.at(-1) ?? null;

/**
 * The chart's figures. `pacePercent` is the server's projection of the weekly window at reset
 * (UsageWindow.pace); in percent it is drawn as given, and in tokens the same straight line is
 * drawn through this week's own tokens (now's tokens times 168 over now's hour).
 */
export const weeklyChart = (
  weekly: {
    readonly current: ReadonlyArray<UsagePoint>;
    readonly previous: ReadonlyArray<UsagePoint>;
  },
  per: TokensPerPercent | null,
  pacePercent: number | null,
): WeeklyChart => {
  const perPercent = perPercentOf(per);
  const scale = (tokens: number): number => (perPercent === null ? tokens : tokens / perPercent);
  const current = weekly.current.map((point) => [point.hour, scale(point.tokens)] as const);
  const previous = weekly.previous.map((point) => [point.hour, scale(point.tokens)] as const);
  const now = lastOf(current);
  const lastWeek = lastOf(previous)?.[1] ?? null;
  let pace: number | null = null;
  if (perPercent !== null) {
    pace = pacePercent;
  } else if (now !== null && now[0] > 0 && pacePercent !== null) {
    pace = (now[1] * weekHours) / now[0];
  }
  const highest = Math.max(now?.[1] ?? 0, pace ?? 0, lastWeek ?? 0);
  if (perPercent !== null) {
    // the mockup's 110%, raised to fit a week that runs past the limit
    const top = Math.max(110, highest * 1.05);
    return {
      unit: 'percent',
      top,
      ticks: [0, 50, 100],
      current,
      previous,
      now,
      pace,
      lastWeek,
      limit: 100,
    };
  }
  const top = highest > 0 ? highest * 1.1 : 1;
  return {
    unit: 'tokens',
    top,
    ticks: highest > 0 ? [0, top / 2, top] : [0],
    current,
    previous,
    now,
    pace,
    lastWeek,
    limit: null,
  };
};

/**
 * Spreads the labels at the chart's right edge so none overlaps the next: sorted top down, each sits
 * at least `gap` below the one above it. Returns the value each label is drawn at, by key.
 */
export const spreadLabels = <Key extends string>(
  labels: ReadonlyArray<{ readonly key: Key; readonly value: number }>,
  gap: number,
): Map<Key, number> => {
  const placed = new Map<Key, number>();
  let above: number | null = null;
  for (const label of [...labels].sort((a, b) => b.value - a.value)) {
    const at: number = above !== null && above - label.value < gap ? above - gap : label.value;
    placed.set(label.key, at);
    above = at;
  }
  return placed;
};
