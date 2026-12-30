import type { ResourceHistory, ResourceSeries } from '@shared/validation/ResourceUsage';

import { clamp } from '@/lib/clamp';

import { serviceName } from './machine';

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

export const NAMED_SESSIONS = looks.length;

export interface StackGroup {
  readonly key: string;
  readonly label: string;
  readonly look: SeriesLook;
  readonly values: ReadonlyArray<number | null>;
  readonly members: ReadonlyArray<ReadonlyArray<number | null>>;
  readonly kind: 'session' | 'otherSessions' | 'service';
  readonly service?: string;
}

export interface HistoryStack {
  readonly metric: HistoryMetric;
  readonly unit: 'GB' | '%' | 'cores';
  readonly fromMs: number;
  readonly toMs: number;
  readonly stepMs: number;
  readonly times: ReadonlyArray<number>;
  readonly gaps: ReadonlyArray<boolean>;
  readonly groups: ReadonlyArray<StackGroup>;
  readonly totals: ReadonlyArray<number | null>;
  readonly machine: ReadonlyArray<number | null>;
  readonly capacity: number | null;
  readonly axisMax: number;
  readonly tickStep: number;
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

export const buildStack = (history: ResourceHistory, metric: HistoryMetric): HistoryStack => {
  const { length } = history.times;
  const { cores, memoryTotalBytes } = history.machine;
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

export const bucketAt = (stack: HistoryStack, timeMs: number): number => {
  if (stack.times.length === 0) {
    return -1;
  }
  const first = stack.times[0] ?? stack.fromMs;
  const index = Math.floor((timeMs - first) / stack.stepMs);
  return clamp(index, 0, stack.times.length - 1);
};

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

export interface ReadoutLine {
  readonly key: string;
  readonly look: SeriesLook;
  readonly label: string;
  readonly value: number;
}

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

export const gapRuns = (stack: HistoryStack): Array<GapRun> => runsWhere(stack.gaps, true);

export const readRuns = (stack: HistoryStack): Array<GapRun> => runsWhere(stack.gaps, false);

export const formatClock = (timeMs: number, timeZone: string): string =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(timeMs);

export const formatDayClock = (timeMs: number, timeZone: string): string =>
  `${new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', day: 'numeric' }).format(timeMs)} ${formatClock(timeMs, timeZone)}`;

export const axisLabel = (stack: HistoryStack, timeMs: number, timeZone: string): string =>
  stack.toMs - stack.fromMs > 2 * DAY_MS
    ? new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', day: 'numeric' }).format(
        timeMs,
      )
    : formatClock(timeMs, timeZone);

export const formatChartValue = (stack: HistoryStack, value: number): string => {
  if (stack.unit === 'GB') {
    return `${value.toFixed(1)} GB`;
  }
  return stack.unit === '%' ? `${Math.round(value)}%` : `${value.toFixed(1)} cores`;
};

export const formatAxisValue = (stack: HistoryStack, value: number): string => {
  const shown = Number.isInteger(value) ? String(value) : value.toFixed(1);
  if (stack.unit === 'GB') {
    return `${shown}G`;
  }
  return stack.unit === '%' ? `${shown}%` : `${shown}c`;
};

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

export interface HourRow {
  readonly startMs: number;
  readonly average: number | null;
  readonly peak: number | null;
  readonly machinePeak: number | null;
}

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
