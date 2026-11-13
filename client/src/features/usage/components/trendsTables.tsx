import type { UsageTrends } from '@shared/validation/UsageTabs';

import type { AgentInfos } from '../logic/agentInfos';
import { agentChips } from '../logic/agentInfos';
import { sparkLabel } from '../logic/buckets';
import { compareLabel } from '../logic/format';
import type { DayRow, TrendSeries, TrendTableRow } from '../logic/trends';
import { bucketName, dayColumns, metricInfo, splitColumns } from '../logic/trends';
import { AgentName } from './ModelChip';
import { Spark } from './Spark';
import type { TabTableSpec } from './TabTable';

/*
 * The Trends tab's two tables as `TabTableSpec`s (docs/mockups/usage.html, `tabTrends`): each agent
 * or model against the range before, and day by day (hour by hour on Today) against the same day a
 * week earlier. The columns are `logic/trends.ts`; this adds how a name and the small chart are drawn.
 */

/** The widest a bar of the small chart is, and the width its whole row of bars may take. */
const SPARK_MOST = 9;
const SPARK_ROW = 130;

export const splitSpec = (
  data: UsageTrends,
  agents: AgentInfos,
  timeZone: string,
): TabTableSpec<TrendTableRow> => {
  const { show } = metricInfo[data.metric];
  const names = data.buckets.map((bucket) => bucketName(data, bucket.from, timeZone));
  const byModel = data.split === 'model';
  return {
    id: `trends-split-${data.split}`,
    title: `${byModel ? 'Per model' : 'Per agent'}, against the range before`,
    sub:
      data.range.previous === null
        ? 'All time has no earlier range to compare.'
        : `The range before is ${compareLabel(data.range, timeZone)}.`,
    searchNoun: byModel ? 'models' : 'agents',
    columns: splitColumns(
      data.metric,
      data.split,
      (row) => (
        <Spark
          values={row.series}
          barWidth={Math.max(2, Math.min(SPARK_MOST, Math.floor(SPARK_ROW / row.series.length)))}
          label={sparkLabel(names, row.series, show, data.size)}
        />
      ),
      data.size,
    ),
    chips: byModel ? [{ id: 'all', label: 'All' }] : agentChips<TrendTableRow>(agents),
    sort: { key: 'value', direction: 'desc' },
    rowKey: (row) => row.key,
    rowName: (row) => row.name,
    nameCell: (row) =>
      byModel ? (
        <b className="truncate font-medium">{row.name}</b>
      ) : (
        <AgentName name={row.name} info={agents?.get(row.key)} />
      ),
    empty: 'Nothing ran in this range.',
  };
};

export const daySpec = (
  data: UsageTrends,
  series: ReadonlyArray<TrendSeries>,
): TabTableSpec<DayRow> => {
  const unit = data.size;
  return {
    id: `trends-day-${data.split}`,
    title: unit === 'hour' ? 'Hour by hour' : 'Day by day',
    sub: `Each ${unit} against the same ${unit} a week earlier. Columns adds one per ${data.split}.`,
    searchNoun: null,
    columns: dayColumns(data.metric, unit, series),
    chips: [{ id: 'all', label: 'All' }],
    sort: { key: 'at', direction: 'desc' },
    rowKey: (row) => row.key,
    rowName: (row) => row.name,
    nameCell: (row) => <b className="font-medium">{row.name}</b>,
    empty: 'Nothing ran in this range.',
  };
};
