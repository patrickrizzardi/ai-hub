import type { ResourceHistory, ResourceSeries } from '@shared/validation/ResourceUsage';

import { serviceName } from './machine';

/*
 * The Machine tab's history (the approved frame of card #1473): the window each of Today, Yesterday
 * and 7 days asks the server for, how a project's series stack into the chart's areas, where the
 * gaps are, and what the readout says about one minute. The server answers in columns (shared/
 * validation/ResourceUsage.ts): `times` are bucket starts, every other array lines up with them, and
 * a null is a bucket in which the hub took no reading (a gap, never joined by a line) where 0 is a
 * reading of nothing running.
 *
 * Memory is drawn in GB (1 GB is 1024 MB, as the live figures read). CPU is drawn as a share of the
 * machine when the answer carries the machine's core count, else in cores.
 */

const GIB = 1024 ** 3;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export type HistoryMetric = 'memory' | 'cpu';
export type HistoryRangeName = 'today' | 'yesterday' | 'week';

export const historyRanges: ReadonlyArray<{
  readonly id: HistoryRangeName;
  readonly label: string;
}> = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'week', label: '7 days' },
];

export const historyMetrics: ReadonlyArray<{ readonly id: HistoryMetric; readonly label: string }> =
  [
    { id: 'memory', label: 'Memory' },
    { id: 'cpu', label: 'CPU' },
  ];

/**
 * The window a range asks for, as ISO times for `?from=&to=`: Today from local midnight to now,
 * Yesterday the day before it, 7 days the week up to now (the most the server answers in one read).
 */
export const historyWindow = (
  range: HistoryRangeName,
  now: number,
): { readonly from: string; readonly to: string } => {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  if (range === 'today') {
    return { from: midnight.toISOString(), to: new Date(now).toISOString() };
  }
  if (range === 'yesterday') {
    const before = new Date(midnight);
    before.setDate(before.getDate() - 1);
    return { from: before.toISOString(), to: midnight.toISOString() };
  }
  return { from: new Date(now - 7 * DAY_MS).toISOString(), to: new Date(now).toISOString() };
};

/** The classes of one colour of the chart: an area and its edge, and a key's swatch. */
export interface SeriesLook {
  readonly area: string;
  readonly swatch: string;
}

const looks: ReadonlyArray<SeriesLook> = [
  { area: 'fill-series-1 stroke-series-1', swatch: 'bg-series-1' },
  { area: 'fill-series-2 stroke-series-2', swatch: 'bg-series-2' },
  { area: 'fill-series-3 stroke-series-3', swatch: 'bg-series-3' },
];
const otherSessionsLook: SeriesLook = {
  area: 'fill-series-6 stroke-series-6',
  swatch: 'bg-series-6',
};
const serviceLooks: Readonly<Record<string, SeriesLook>> = {
  postgres: { area: 'fill-series-5 stroke-series-5', swatch: 'bg-series-5' },
  dragonfly: { area: 'fill-series-4 stroke-series-4', swatch: 'bg-series-4' },
  mysql: { area: 'fill-series-8 stroke-series-8', swatch: 'bg-series-8' },
};
const otherServiceLook: SeriesLook = {
  area: 'fill-series-7 stroke-series-7',
  swatch: 'bg-series-7',
};

/** The sessions named in the chart and its readout; the rest are "Other sessions". */
export const NAMED_SESSIONS = looks.length;

/** One area of the chart: a session, the other sessions together, or one kind of service. */
export interface StackGroup {
  readonly key: string;
  readonly label: string;
  readonly look: SeriesLook;
  /** In the chart's unit, one per bucket; null in a gap. */
  readonly values: ReadonlyArray<number | null>;
  /** How many series it adds up; the readout counts the ones running at the minute it shows. */
  readonly members: ReadonlyArray<ReadonlyArray<number | null>>;
  readonly kind: 'session' | 'otherSessions' | 'service';
  /** The service's name, for the readout's "Postgres ×2". */
  readonly service?: string;
}

export interface HistoryStack {
  readonly metric: HistoryMetric;
  /** "GB", "%" or "cores": what the values are in. */
  readonly unit: 'GB' | '%' | 'cores';
  readonly fromMs: number;
  readonly toMs: number;
  readonly stepMs: number;
  readonly times: ReadonlyArray<number>;
  /** True for a bucket in which the hub took no reading. */
  readonly gaps: ReadonlyArray<boolean>;
  /** Bottom area first. */
  readonly groups: ReadonlyArray<StackGroup>;
  /** The project's total per bucket (every group added), null in a gap. */
  readonly totals: ReadonlyArray<number | null>;
  /** The whole machine's use per bucket, null with no machine reading. */
  readonly machine: ReadonlyArray<number | null>;
  /** The line for the machine's capacity (its memory, or all its CPU); null when not known. */
  readonly capacity: number | null;
  /** The top of the axis, a multiple of `tickStep`. */
  readonly axisMax: number;
  readonly tickStep: number;
  /** The other projects' totals per bucket, in the same unit. */
  readonly otherProjects: ReadonlyArray<{
    readonly name: string;
    readonly values: ReadonlyArray<number | null>;
  }>;
}

const chartUnit = (metric: HistoryMetric, machineCores: number | null): HistoryStack['unit'] => {
  if (metric === 'memory') {
    return 'GB';
  }
  return machineCores === null ? 'cores' : '%';
};

/** The step of an axis whose top is about `top`: four steps, each a figure that reads round (16, 25, 2.5). O(1). */
export const axisStep = (top: number): number => {
  const raw = Math.max(top, Number.EPSILON) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const fits = [1, 1.6, 2, 2.5, 4, 5, 8, 10].find((one) => one * magnitude >= raw * 0.9999);
  return (fits ?? 10) * magnitude;
};

const addColumns = (
  columns: ReadonlyArray<ReadonlyArray<number | null>>,
  length: number,
  gaps: ReadonlyArray<boolean>,
): Array<number | null> =>
  Array.from({ length }, (_, index) =>
    gaps[index] === true
      ? null
      : columns.reduce<number>((sum, column) => sum + (column[index] ?? 0), 0),
  );

/** Whether a bucket is a gap: no series, no machine figure and no other project has a reading in it. */
const gapsOf = (history: ResourceHistory): Array<boolean> =>
  history.times.map((_, index) => {
    const hasReading =
      history.machine.memoryUsedBytes[index] !== null ||
      history.machine.cpuCores[index] !== null ||
      history.series.some(
        (series) => series.memoryBytes[index] !== null || series.cpuCores[index] !== null,
      );
    return !hasReading;
  });

const seriesLabel = (series: ResourceSeries): string => {
  if (series.kind === 'service') {
    return `${serviceName(series.service ?? 'service')} ${series.version ?? ''}`.trim();
  }
  const title = series.title ?? 'Untitled session';
  return series.agentName === null ? title : `${title} · ${series.agentName}`;
};

/**
 * Turns a history answer into the chart's stack for a metric: sessions ranked by their peak, the
 * heaviest three named and the rest one "Other sessions" area, the services one area per kind, and
 * the machine and other projects in the same unit. O(series x buckets) time and memory.
 */
export const buildStack = (history: ResourceHistory, metric: HistoryMetric): HistoryStack => {
  const { length } = history.times;
  const { cores, memoryTotalBytes } = history.machine;
  // CPU is a share of the machine when its core count is known, else cores
  const machineCores = metric === 'cpu' && cores !== null && cores > 0 ? cores : null;
  const unit = chartUnit(metric, machineCores);
  const convert = (raw: number | null): number | null => {
    if (raw === null) {
      return null;
    }
    if (metric === 'memory') {
      return raw / GIB;
    }
    return machineCores === null ? raw : (raw / machineCores) * 100;
  };
  const column = (values: ReadonlyArray<number | null>): Array<number | null> =>
    values.map(convert);
  const rawOf = (series: ResourceSeries): ReadonlyArray<number | null> =>
    column(metric === 'memory' ? series.memoryBytes : series.cpuCores);
  const gaps = gapsOf(history);
  const peak = (values: ReadonlyArray<number | null>): number =>
    values.reduce<number>((high, value) => Math.max(high, value ?? 0), 0);

  const sessions = history.series
    .filter((series) => series.kind === 'session')
    .map((series) => ({ series, values: rawOf(series) }))
    .sort((left, right) => peak(right.values) - peak(left.values));
  const named = sessions.slice(0, NAMED_SESSIONS);
  const rest = sessions.slice(NAMED_SESSIONS);

  const serviceKinds = [
    ...new Set(
      history.series.filter((series) => series.kind === 'service').map((s) => s.service ?? ''),
    ),
  ].sort();
  const serviceGroups: Array<StackGroup> = serviceKinds.map((service) => {
    const members = history.series
      .filter((series) => series.kind === 'service' && (series.service ?? '') === service)
      .map(rawOf);
    return {
      key: `service-${service}`,
      label: serviceName(service),
      look: serviceLooks[service] ?? otherServiceLook,
      values: addColumns(members, length, gaps),
      members,
      kind: 'service',
      service,
    };
  });
  const restGroup: Array<StackGroup> =
    rest.length === 0
      ? []
      : [
          {
            key: 'other-sessions',
            label: 'Other sessions',
            look: otherSessionsLook,
            values: addColumns(
              rest.map((one) => one.values),
              length,
              gaps,
            ),
            members: rest.map((one) => one.values),
            kind: 'otherSessions',
          },
        ];
  // heaviest on top: the named sessions go in lightest first
  const namedGroups: Array<StackGroup> = named
    .map((one, rank): StackGroup => ({
      key: `session-${one.series.id}`,
      label: seriesLabel(one.series),
      look: looks[rank] ?? otherSessionsLook,
      values: addColumns([one.values], length, gaps),
      members: [one.values],
      kind: 'session',
    }))
    .reverse();
  const groups = [...serviceGroups, ...restGroup, ...namedGroups];

  const totals = addColumns(
    groups.map((group) => group.values),
    length,
    gaps,
  );
  const machine = column(
    metric === 'memory' ? history.machine.memoryUsedBytes : history.machine.cpuCores,
  ).map((value, index) => (gaps[index] === true ? null : value));
  const capacity =
    machineCores === null ? convert(metric === 'memory' ? memoryTotalBytes : cores) : 100;
  const highest = Math.max(capacity ?? 0, peak(totals), peak(machine));
  const tickStep = axisStep(highest);
  return {
    metric,
    unit,
    fromMs: Date.parse(history.from),
    toMs: Date.parse(history.to),
    stepMs: history.stepMs,
    times: history.times,
    gaps,
    groups,
    totals,
    machine,
    capacity,
    axisMax: tickStep * Math.max(1, Math.ceil(highest / tickStep - 1e-9)),
    tickStep,
    otherProjects: history.otherProjects.map((project) => ({
      name: project.projectName ?? 'No project',
      values: column(metric === 'memory' ? project.memoryBytes : project.cpuCores),
    })),
  };
};

/** The index of the bucket a time falls in, clamped to the buckets there are; -1 with none. O(1). */
export const bucketAt = (stack: HistoryStack, timeMs: number): number => {
  if (stack.times.length === 0) {
    return -1;
  }
  const first = stack.times[0] ?? stack.fromMs;
  const index = Math.floor((timeMs - first) / stack.stepMs);
  return Math.min(stack.times.length - 1, Math.max(0, index));
};

/** The index of the bucket where the machine (else the project) peaked; -1 when every bucket is a gap. O(buckets). */
export const peakBucket = (stack: HistoryStack): number => {
  let best = -1;
  let bestValue = -1;
  stack.times.forEach((_, index) => {
    const value = stack.machine[index] ?? stack.totals[index];
    if (value !== null && value !== undefined && value > bestValue) {
      best = index;
      bestValue = value;
    }
  });
  return best;
};

/** Steps `index` by `by` buckets over the buckets that have a reading, staying in range; a gap is passed over. */
export const stepBucket = (stack: HistoryStack, index: number, by: number): number => {
  const direction = Math.sign(by);
  let next = index;
  for (let moved = 0; moved < Math.abs(by); moved += 1) {
    let candidate = next + direction;
    while (candidate >= 0 && candidate < stack.times.length && stack.gaps[candidate] === true) {
      candidate += direction;
    }
    if (candidate < 0 || candidate >= stack.times.length) {
      break;
    }
    next = candidate;
  }
  return next;
};

/** One line of the readout: what an area held at the minute. */
export interface ReadoutLine {
  readonly key: string;
  readonly look: SeriesLook;
  readonly label: string;
  readonly value: number;
}

/** What the readout says about one minute (a bucket), top area first. */
export interface Readout {
  readonly timeMs: number;
  readonly total: number;
  readonly machine: number | null;
  readonly lines: ReadonlyArray<ReadoutLine>;
  readonly others: ReadonlyArray<{ readonly name: string; readonly value: number }>;
}

const readoutLabel = (group: StackGroup, running: number): string => {
  if (group.kind === 'otherSessions') {
    return `${running} other session${running === 1 ? '' : 's'}`;
  }
  return group.kind === 'service' && running > 1 ? `${group.label} ×${running}` : group.label;
};

/**
 * The readout for a bucket, or null for a gap (nothing was read). Lines for areas with nothing in
 * the minute are left out; "Other sessions" counts the sessions running in it ("4 other sessions")
 * and a service kind with several running reads "Postgres ×2". O(groups x members).
 */
export const readoutAt = (stack: HistoryStack, index: number): Readout | null => {
  const timeMs = stack.times[index];
  const total = stack.totals[index];
  if (timeMs === undefined || total === null || total === undefined) {
    return null;
  }
  const running = (group: StackGroup): number =>
    group.members.filter((member) => (member[index] ?? 0) > 0).length;
  const lines = [...stack.groups]
    .reverse()
    .map((group): ReadoutLine => {
      const count = running(group);
      const label = readoutLabel(group, count);
      return { key: group.key, look: group.look, label, value: group.values[index] ?? 0 };
    })
    .filter((line) => line.value > 0);
  return {
    timeMs,
    total,
    machine: stack.machine[index] ?? null,
    lines,
    others: stack.otherProjects
      .map((project) => ({ name: project.name, value: project.values[index] ?? 0 }))
      .filter((project) => project.value > 0)
      .sort((left, right) => right.value - left.value),
  };
};

/** A run of consecutive buckets, from the index of the first to the index of the last. */
export interface GapRun {
  readonly first: number;
  readonly last: number;
}

const runsWhere = (flags: ReadonlyArray<boolean>, wanted: boolean): Array<GapRun> => {
  const runs: Array<GapRun> = [];
  let start = -1;
  flags.forEach((flag, index) => {
    if (flag === wanted && start < 0) {
      start = index;
    }
    if (flag !== wanted && start >= 0) {
      runs.push({ first: start, last: index - 1 });
      start = -1;
    }
  });
  if (start >= 0) {
    runs.push({ first: start, last: flags.length - 1 });
  }
  return runs;
};

/** The runs of consecutive gap buckets, in order. O(buckets). */
export const gapRuns = (stack: HistoryStack): Array<GapRun> => runsWhere(stack.gaps, true);

/** The runs of buckets that have a reading: what each area is drawn over. O(buckets). */
export const readRuns = (stack: HistoryStack): Array<GapRun> => runsWhere(stack.gaps, false);

/** "14:32" in the zone. */
export const formatClock = (timeMs: number, timeZone: string): string =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(timeMs);

/** "Mon 30 14:32" in the zone: a minute over a range of days. */
export const formatDayClock = (timeMs: number, timeZone: string): string =>
  `${new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', day: 'numeric' }).format(timeMs)} ${formatClock(timeMs, timeZone)}`;

/** The label of an x-axis tick: the hour over a day, the day over a week. */
export const axisLabel = (stack: HistoryStack, timeMs: number, timeZone: string): string =>
  stack.toMs - stack.fromMs > 2 * DAY_MS
    ? new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', day: 'numeric' }).format(
        timeMs,
      )
    : formatClock(timeMs, timeZone);

/** A figure of the chart's unit: "31.2 GB", "38%", "6.1 cores". */
export const formatChartValue = (stack: HistoryStack, value: number): string => {
  if (stack.unit === 'GB') {
    return `${value.toFixed(1)} GB`;
  }
  return stack.unit === '%' ? `${Math.round(value)}%` : `${value.toFixed(1)} cores`;
};

/** An axis figure: "16G", "50%", "4c". */
export const formatAxisValue = (stack: HistoryStack, value: number): string => {
  const shown = Number.isInteger(value) ? String(value) : value.toFixed(1);
  if (stack.unit === 'GB') {
    return `${shown}G`;
  }
  return stack.unit === '%' ? `${shown}%` : `${shown}c`;
};

/** The hours (or days, over a week) the x axis is marked at: bucket indexes whose time starts a new tick period. */
export const axisTicks = (stack: HistoryStack, timeZone: string): Array<number> => {
  const span = stack.toMs - stack.fromMs;
  const period = span > 2 * DAY_MS ? DAY_MS : 3 * HOUR_MS;
  const offset = zoneOffsetMs(stack.fromMs, timeZone);
  const ticks: Array<number> = [];
  let previous = Math.floor((stack.fromMs + offset) / period) - 1;
  stack.times.forEach((time, index) => {
    const slot = Math.floor((time + offset) / period);
    if (slot !== previous) {
      ticks.push(index);
      previous = slot;
    }
  });
  return ticks;
};

/** The zone's offset from UTC at `timeMs`, in ms (the zone `timeZone` names, DST included). */
const zoneOffsetMs = (timeMs: number, timeZone: string): number => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(timeMs);
  const get = (type: string): number => Number(parts.find((part) => part.type === type)?.value);
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return asUtc - Math.floor(timeMs / 1000) * 1000;
};

/** One row of the hour-by-hour table that follows the chart. */
export interface HourRow {
  readonly startMs: number;
  /** The project's average over the hour's readings, and its highest reading; null with none. */
  readonly average: number | null;
  readonly peak: number | null;
  readonly machinePeak: number | null;
}

/** The chart's figures hour by hour, for a screen reader: average and peak of the project, peak of the machine. O(buckets). */
export const hourRows = (stack: HistoryStack, timeZone: string): Array<HourRow> => {
  const offset = zoneOffsetMs(stack.fromMs, timeZone);
  const hours = new Map<
    number,
    { sum: number; count: number; peak: number; machine: number | null }
  >();
  stack.times.forEach((time, index) => {
    const total = stack.totals[index];
    if (total === null || total === undefined) {
      return;
    }
    const hour = Math.floor((time + offset) / HOUR_MS) * HOUR_MS - offset;
    const held = hours.get(hour) ?? { sum: 0, count: 0, peak: 0, machine: null };
    const machine = stack.machine[index] ?? null;
    hours.set(hour, {
      sum: held.sum + total,
      count: held.count + 1,
      peak: Math.max(held.peak, total),
      machine: machine === null ? held.machine : Math.max(held.machine ?? 0, machine),
    });
  });
  return [...hours.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([startMs, held]) => ({
      startMs,
      average: held.sum / held.count,
      peak: held.peak,
      machinePeak: held.machine,
    }));
};
