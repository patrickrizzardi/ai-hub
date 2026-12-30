import type { UsagePoint, WeekReport } from '@shared/validation/UsageStats';

import { tokensPerPercentOf } from './format';

export const weekHours = 168;

export interface WeeklyChart {
  readonly unit: 'percent' | 'tokens';
  readonly top: number;
  readonly ticks: ReadonlyArray<number>;
  readonly current: ReadonlyArray<readonly [number, number]>;
  readonly previous: ReadonlyArray<readonly [number, number]>;
  readonly now: readonly [number, number] | null;
  readonly pace: number | null;
  readonly lastWeek: number | null;
  readonly limit: number | null;
}

const lastOf = (
  points: ReadonlyArray<readonly [number, number]>,
): readonly [number, number] | null => points.at(-1) ?? null;

export const weeklyChart = (
  weekly: {
    readonly current: ReadonlyArray<UsagePoint>;
    readonly previous: ReadonlyArray<UsagePoint>;
  },
  week: WeekReport | null,
  pacePercent: number | null,
): WeeklyChart => {
  const tokensPerPercent = tokensPerPercentOf(week);
  const scale = (tokens: number): number =>
    tokensPerPercent === null ? tokens : tokens / tokensPerPercent;
  const current = weekly.current.map((point) => [point.hour, scale(point.tokens)] as const);
  const previous = weekly.previous.map((point) => [point.hour, scale(point.tokens)] as const);
  const now = lastOf(current);
  const lastWeek = lastOf(previous)?.[1] ?? null;
  let pace: number | null = null;
  if (tokensPerPercent !== null) {
    pace = pacePercent;
  } else if (now !== null && now[0] > 0 && pacePercent !== null) {
    pace = (now[1] * weekHours) / now[0];
  }
  const highest = Math.max(now?.[1] ?? 0, pace ?? 0, lastWeek ?? 0);
  if (tokensPerPercent !== null) {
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
