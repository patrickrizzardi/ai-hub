import type { TrendMetric, TrendSplit, UsageTrends } from '@shared/validation/UsageTabs';
import type { ReactNode } from 'react';

import { NO_AGENT_KEY, NO_AGENT_NAME } from './agentInfos';
import type { BarColumn } from './bars';
import {
  formatCount,
  formatHours,
  formatUsageTokens,
  shortDay,
  timeOfDay,
  weekdayDayMonth,
} from './format';
import { agentColours, modelColours } from './shares';
import type { CellFormat, DataColumn } from './tableColumns';

/*
 * The Trends tab as data (docs/mockups/usage.html, `tabTrends`): which of four figures the chart
 * and tables show, the series it is split into and their colours, the chart's columns, and the rows
 * of its two tables. Every figure is the server's (shared/validation/UsageTabs.ts,
 * `UsageTrendsSchema`); the client only places them: a bucket's parts as a stack, its week-earlier
 * figure as a tick, a series as a table row.
 */

interface MetricInfo {
  /** The switch's label and the first tile's name. */
  readonly label: string;
  readonly format: CellFormat;
  readonly show: (value: number) => string;
  /** What the figure counts, for the first tile's tooltip. */
  readonly tip: string;
}

export const metricInfo: Readonly<Record<TrendMetric, MetricInfo>> = {
  tokens: {
    label: 'Tokens',
    format: 'tokens',
    show: formatUsageTokens,
    tip: 'Tokens of the usage rows: input, output, cache reads and cache writes',
  },
  time: {
    label: 'Agent-hours',
    format: 'hours',
    show: formatHours,
    tip: 'Agent-hours: every result’s wall time added, so runs side by side count twice',
  },
  runs: {
    label: 'Runs',
    format: 'count',
    show: formatCount,
    tip: 'Sessions with usage in the range, each counted in the bucket of its first usage row',
  },
  findings: {
    label: 'Findings',
    format: 'count',
    show: formatCount,
    tip: 'Findings of the reviewer runs that ended, every round counted, placed as their run is; a run that ended without a verdict is counted here although the Quality tab leaves it out',
  },
};

export const splitLabels: Readonly<Record<TrendSplit, string>> = {
  agent: 'By agent',
  model: 'By model',
};

export interface TrendSeries {
  /** An agent's id or a model's name; the no-agent part has `NO_AGENT_KEY`. */
  readonly key: string;
  readonly name: string;
  /** A Tailwind background class. */
  readonly colour: string;
}

/**
 * The series the chart stacks, most of the metric first: every agent or model with some of it in
 * the range, and (per agent) sessions with no agent last. An agent keeps the colour it has on the
 * Spend tab's plan bars, a model the colour it has in Efficiency's model mix, sessions with no agent grey.
 */
export const trendSeries = (data: UsageTrends): Array<TrendSeries> => {
  const named = data.rows.filter((row) => row.value > 0);
  const colours = agentColours(named.map((row) => row.name));
  const series = named.map((row) => ({
    key: row.key,
    name: row.name,
    colour:
      data.split === 'model'
        ? (modelColours[row.key] ?? 'bg-faint')
        : (colours.get(row.name) ?? 'bg-faint'),
  }));
  return data.noAgent !== null && data.noAgent.value > 0
    ? [...series, { key: NO_AGENT_KEY, name: NO_AGENT_NAME, colour: 'bg-faint' }]
    : series;
};

/** A bucket's part for a series: the sessions with no agent have their own figure. */
const partOf = (bucket: UsageTrends['buckets'][number], key: string): number =>
  key === NO_AGENT_KEY ? bucket.noAgent : (bucket.parts[key] ?? 0);

/** What a bucket is called: an hour for Today ("14:00"), else the day ("Mon 9 Nov"). */
export const bucketName = (data: UsageTrends, from: string, timeZone: string): string =>
  data.size === 'hour' ? timeOfDay(from, timeZone) : weekdayDayMonth(from, timeZone);

/** The chart's columns: one per bucket, stacked by series, with the same bucket a week earlier as its tick. */
export const trendColumns = (
  data: UsageTrends,
  series: ReadonlyArray<TrendSeries>,
  timeZone: string,
): Array<BarColumn> => {
  const { show } = metricInfo[data.metric];
  return data.buckets.map((bucket) => {
    const parts = series.map((one) => ({
      key: one.key,
      colour: one.colour,
      value: partOf(bucket, one.key),
    }));
    const held = series.filter((one) => partOf(bucket, one.key) > 0);
    const earlier =
      bucket.weekEarlier === null ? '' : `, a week earlier ${show(bucket.weekEarlier)}`;
    const split =
      held.length > 1
        ? ` (${held.map((one) => `${one.name} ${show(partOf(bucket, one.key))}`).join(', ')})`
        : '';
    return {
      key: bucket.from,
      axis:
        data.size === 'hour'
          ? String(Number(timeOfDay(bucket.from, timeZone).slice(0, 2)))
          : shortDay(bucket.from, timeZone),
      tip: `${bucketName(data, bucket.from, timeZone)}: ${show(bucket.value)}${earlier}${split}`,
      parts,
      tick: bucket.weekEarlier,
    };
  });
};

/** A row of the per-agent or per-model table: the server's figures and the metric in each bucket. */
export interface TrendTableRow {
  readonly key: string;
  readonly name: string;
  readonly value: number;
  readonly previous: number | null;
  /** (value - previous) / previous; null with no previous, or a previous of 0. */
  readonly change: number | null;
  readonly share: number | null;
  /** The metric in each bucket, for the row's small chart. */
  readonly series: ReadonlyArray<number>;
}

const changeOf = (value: number, previous: number | null): number | null =>
  previous === null || previous === 0 ? null : (value - previous) / previous;

/**
 * The table's rows: the answer's, then (per agent) sessions with no agent as a row of their own
 * when they have some of the metric in the range or before, so the rows add up to the total tile.
 */
export const trendTableRows = (data: UsageTrends): Array<TrendTableRow> => {
  const total = data.tiles.total.value;
  const rows = data.rows.map((row) => ({
    ...row,
    series: data.buckets.map((bucket) => bucket.parts[row.key] ?? 0),
  }));
  const none = data.noAgent;
  if (none === null || (none.value === 0 && (none.previous ?? 0) === 0)) {
    return rows;
  }
  return [
    ...rows,
    {
      key: NO_AGENT_KEY,
      name: NO_AGENT_NAME,
      value: none.value,
      previous: none.previous,
      change: changeOf(none.value, none.previous),
      share: total === 0 ? null : none.value / total,
      series: data.buckets.map((bucket) => bucket.noAgent),
    },
  ];
};

/** The longest run of buckets whose small chart lists each one in its tooltip. */
const SPARK_LIST_LIMIT = 31;

/** What a row's small chart says: each bucket and its figure, or for a long range only the most. */
export const sparkLabel = (
  names: ReadonlyArray<string>,
  values: ReadonlyArray<number>,
  show: (value: number) => string,
  unit: 'hour' | 'day',
): string =>
  values.length > SPARK_LIST_LIMIT
    ? `${values.length} ${unit}s, the most ${show(Math.max(0, ...values))}`
    : values.map((value, index) => `${names[index] ?? ''} ${show(value)}`).join(', ');

/** The columns of the per-agent or per-model table, in the mockup's order. */
export const splitColumns = (
  metric: TrendMetric,
  split: TrendSplit,
  chart: (row: TrendTableRow) => ReactNode,
  unit: 'hour' | 'day',
): Array<DataColumn<TrendTableRow>> => {
  const { label, format } = metricInfo[metric];
  return [
    {
      key: 'name',
      label: split === 'model' ? 'Model' : 'Agent',
      format: 'text',
      value: (row) => row.name,
    },
    { key: 'value', label, format, value: (row) => row.value },
    { key: 'previous', label: 'Range before', format, value: (row) => row.previous },
    {
      key: 'change',
      label: 'Change',
      format: 'change',
      tip: 'This range against the range before',
      value: (row) => row.change,
    },
    {
      key: 'share',
      label: 'Share',
      format: 'rate',
      tip: `Its share of the range’s ${label.toLowerCase()}`,
      value: (row) => row.share,
    },
    {
      key: 'series',
      label: `Per ${unit}`,
      format: 'text',
      sortable: false,
      tableOnly: true,
      value: (row) => row.series.join(', '),
      cell: chart,
    },
  ];
};

/** A day or hour of the day-by-day table: the metric in it, a week earlier, and its split by series. */
export interface DayRow {
  /** The bucket's start, ISO. */
  readonly key: string;
  readonly name: string;
  /** The bucket's start in epoch milliseconds, for ordering by date. */
  readonly at: number;
  readonly value: number;
  readonly weekEarlier: number | null;
  readonly change: number | null;
  readonly parts: Readonly<Record<string, number>>;
}

export const dayRows = (
  data: UsageTrends,
  series: ReadonlyArray<TrendSeries>,
  timeZone: string,
): Array<DayRow> =>
  data.buckets.map((bucket) => ({
    key: bucket.from,
    name: bucketName(data, bucket.from, timeZone),
    at: Date.parse(bucket.from),
    value: bucket.value,
    weekEarlier: bucket.weekEarlier,
    change: changeOf(bucket.value, bucket.weekEarlier),
    parts: Object.fromEntries(series.map((one) => [one.key, partOf(bucket, one.key)])),
  }));

/** The columns of the day-by-day table; each series is a column of its own, the first three shown. */
export const dayColumns = (
  metric: TrendMetric,
  unit: 'hour' | 'day',
  series: ReadonlyArray<TrendSeries>,
): Array<DataColumn<DayRow>> => {
  const { label, format } = metricInfo[metric];
  return [
    {
      key: 'name',
      label: unit === 'hour' ? 'Hour' : 'Day',
      format: 'text',
      value: (row) => row.name,
    },
    {
      key: 'at',
      label: 'Order',
      menuLabel: 'Date order',
      format: 'when',
      defaultOn: false,
      value: (row) => row.at,
    },
    { key: 'value', label, format, value: (row) => row.value },
    {
      key: 'weekEarlier',
      label: 'A week earlier',
      format,
      tip: `The same ${unit} seven days before`,
      value: (row) => row.weekEarlier,
    },
    {
      key: 'change',
      label: 'Change',
      format: 'change',
      tip: `This ${unit} against the same ${unit} a week earlier`,
      value: (row) => row.change,
    },
    ...series.map((one, index): DataColumn<DayRow> => ({
      key: `series:${one.key}`,
      label: one.name,
      format,
      defaultOn: index < 3,
      value: (row) => {
        const part = row.parts[one.key] ?? 0;
        return part > 0 ? part : null;
      },
    })),
  ];
};

/** What the tab says about where its figures come from (the side panel with nothing picked). */
export const trendsAbout: ReadonlyArray<string> = [
  'Every series sums the same run list as the Spend tab, so a day’s tokens here add up to that day there: the chart’s columns add up to the first tile, and the table’s rows with the sessions of no agent to the same total. A day runs midnight to midnight in your time zone, an hour on Today.',
  'Runs are counted in the bucket of their first usage row in the range. Findings are those of reviewer runs that ended, placed as their run is; that includes a run that ended without a verdict, which the Quality tab leaves out of reviewer yield and recurring findings.',
  'The tick across a column is the same day (or hour) seven days earlier; there is none where that stretch starts before the account’s first usage row. Week over week adds up the columns that have a tick and sets them against the ticks added up.',
];
