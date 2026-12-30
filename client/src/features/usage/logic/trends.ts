import type { TrendMetric, TrendSplit, UsageTrends } from '@shared/validation/UsageTabs';
import type { ReactNode } from 'react';

import { NO_AGENT_KEY, NO_AGENT_NAME } from './agentInfos';
import type { BarColumn } from './bars';
import { bucketAxis, bucketTitle } from './buckets';
import { formatCount, formatHours, formatUsageTokens } from './format';
import { agentColours, modelColours } from './shares';
import type { CellFormat, DataColumn } from './tableColumns';

interface MetricInfo {
  readonly label: string;
  readonly format: CellFormat;
  readonly show: (value: number) => string;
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
    tip: 'Findings of the reviewer runs that gave a verdict, every round counted, placed as their run is; a run that ended without a verdict reviewed nothing and has none',
  },
};

export const splitLabels: Readonly<Record<TrendSplit, string>> = {
  agent: 'By agent',
  model: 'By model',
};

export interface TrendSeries {
  readonly key: string;
  readonly name: string;
  readonly colour: string;
}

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

const partOf = (bucket: UsageTrends['buckets'][number], key: string): number =>
  key === NO_AGENT_KEY ? bucket.noAgent : (bucket.parts[key] ?? 0);

export const bucketName = (data: UsageTrends, from: string, timeZone: string): string =>
  bucketTitle(data.size, from, timeZone);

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
      axis: bucketAxis(data.size, bucket.from, timeZone),
      tip: `${bucketName(data, bucket.from, timeZone)}: ${show(bucket.value)}${earlier}${split}`,
      parts,
      tick: bucket.weekEarlier,
    };
  });
};

export interface TrendTableRow {
  readonly key: string;
  readonly name: string;
  readonly value: number;
  readonly previous: number | null;
  readonly change: number | null;
  readonly share: number | null;
  readonly series: ReadonlyArray<number>;
}

const changeOf = (value: number, previous: number | null): number | null =>
  previous === null || previous === 0 ? null : (value - previous) / previous;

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

export interface DayRow {
  readonly key: string;
  readonly name: string;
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

export const trendsAbout: ReadonlyArray<string> = [
  'Every series sums the same run list as the Spend tab, so a day’s tokens here add up to that day there: the chart’s columns add up to the first tile, and the table’s rows with the sessions of no agent to the same total. A day runs midnight to midnight in your time zone, an hour on Today.',
  'Runs are counted in the bucket of their first usage row in the range. Findings are those of finished reviewer runs, placed as their run is; a run that ended without a verdict is not finished and its reason is no finding, as on the Quality tab, though its tokens and time stay in the series.',
  'The tick across a column is the same day (or hour) seven days earlier; there is none where that stretch starts before the account’s first usage row. Week over week adds up the columns that have a tick and sets them against the ticks added up.',
];
