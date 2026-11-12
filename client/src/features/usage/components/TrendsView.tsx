import type { TrendMetric, UsageTrends } from '@shared/validation/UsageTabs';
import { trendMetrics, trendSplits } from '@shared/validation/UsageTabs';
import type { ReactElement } from 'react';
import { useId } from 'react';

import { SegmentedControl } from '@/components/ui/SegmentedControl';

import { readFailure, useAgentRows, useTrends } from '../api/queries';
import { agentInfosOf } from '../logic/agentInfos';
import { compareLabel, figureChange, formatChangeRatio, rangeWords } from '../logic/format';
import type { DayRow, TrendTableRow } from '../logic/trends';
import {
  bucketName,
  dayRows,
  metricInfo,
  splitLabels,
  trendColumns,
  trendSeries,
  trendsAbout,
  trendTableRows,
} from '../logic/trends';
import type { Picked } from '../logic/usePickedRow';
import { usePickedRow } from '../logic/usePickedRow';
import { tableState } from '../logic/useTableViews';
import { BarChart, Legend } from './BarChart';
import { Loading, Note } from './Notes';
import type { ViewProps } from './pageParts';
import type { SideContext } from './TabSide';
import { Hint, TabAbout, TabSide } from './TabSide';
import type { TabTableSpec } from './TabTable';
import { SectionHead, TabTable } from './TabTable';
import { Tiles } from './Tiles';
import { daySpec, splitSpec } from './trendsTables';
import { AsideSlot } from './UsageFrame';
import { TabToolbar } from './UsageToolbar';

/*
 * The Trends tab (docs/mockups/usage.html, `tabTrends`): how any of tokens, agent-hours, runs and
 * findings moves over the range, by agent or by model. Four tiles, the range and account switches
 * with the metric and the split, a bar chart per day (per hour on Today) stacked by agent or model
 * with a tick for the same day a week earlier, each agent or model against the range before, and
 * day by day. A row of either table opens everything it holds in the right-hand column. The read
 * is `GET /usage/tabs/trends` (shared/validation/UsageTabs.ts); the metric and the split are in the
 * address (?metric=time&split=model).
 */

const metricLabels = (): Array<{ value: TrendMetric; label: string }> =>
  trendMetrics.map((metric) => ({ value: metric, label: metricInfo[metric].label }));

const TrendsTiles = ({
  data,
  timeZone,
}: {
  readonly data: UsageTrends;
  readonly timeZone: string;
}): ReactElement => {
  const { tiles } = data;
  const { label, show, tip } = metricInfo[data.metric];
  const unit = data.size;
  const count = data.buckets.length;
  const { busiest, weekOverWeek } = tiles;
  return (
    <Tiles
      against={compareLabel(data.range, timeZone)}
      tiles={[
        {
          name: label,
          value: show(tiles.total.value),
          tip,
          change: figureChange(
            tiles.total.value,
            tiles.total.previous,
            data.range.previous !== null,
            'percent',
          ),
        },
        {
          name: `Per ${unit}`,
          value: show(tiles.perBucket),
          unit: 'average',
          change: { kind: 'plain', text: `Over ${count} ${unit}${count === 1 ? '' : 's'}` },
        },
        {
          name: `Busiest ${unit}`,
          value: busiest === null ? '·' : show(busiest.value),
          change: {
            kind: 'plain',
            text: busiest === null ? 'Nothing ran' : bucketName(data, busiest.from, timeZone),
          },
        },
        {
          name: 'Week over week',
          value: weekOverWeek === null ? '·' : formatChangeRatio(weekOverWeek),
          tip: `The range’s ${unit}s added up, against the same ${unit}s a week before`,
          change: { kind: 'plain', text: `Each ${unit} against the same ${unit} a week earlier` },
        },
      ]}
    />
  );
};

/** The chart over the tables: a bar per day or hour, stacked by agent or model. */
const TrendsChart = ({
  data,
  timeZone,
}: {
  readonly data: UsageTrends;
  readonly timeZone: string;
}): ReactElement => {
  const headingId = useId();
  const { label, show } = metricInfo[data.metric];
  const series = trendSeries(data);
  const unit = data.size;
  const title = `${label} per ${unit}, by ${data.split}`;
  return (
    <section aria-labelledby={headingId} className="border-t border-line">
      <SectionHead
        id={headingId}
        title={title}
        sub={`The line on each bar is the same ${unit} a week earlier.`}
      />
      <Legend
        entries={series.map((one) => ({ key: one.key, label: one.name, colour: one.colour }))}
      />
      <div className="px-[18px] pt-2 pb-4 max-[700px]:px-3.5 max-[700px]:pb-3.5">
        <BarChart
          label={title}
          focusable={false}
          format={show}
          columns={trendColumns(data, series, timeZone)}
        />
      </div>
    </section>
  );
};

/** The right-hand column: where the figures come from, or what the picked row holds. */
const TrendsAside = ({
  picked,
  split,
  day,
  rows,
  days,
  side,
}: {
  readonly picked: Picked | null;
  readonly split: TabTableSpec<TrendTableRow>;
  readonly day: TabTableSpec<DayRow>;
  readonly rows: ReadonlyArray<TrendTableRow>;
  readonly days: ReadonlyArray<DayRow>;
  readonly side: SideContext;
}): ReactElement => {
  if (picked === null) {
    return (
      <TabAbout
        about={trendsAbout.map((text) => (
          <Hint key={text}>{text}</Hint>
        ))}
      />
    );
  }
  if (picked.table === day.id) {
    return (
      <TabSide<DayRow>
        spec={day}
        row={days.find((row) => row.key === picked.key) ?? null}
        pickedName={picked.name}
        {...side}
      />
    );
  }
  return (
    <TabSide<TrendTableRow>
      spec={split}
      row={rows.find((row) => row.key === picked.key) ?? null}
      pickedName={picked.name}
      {...side}
    />
  );
};

export const TrendsView = ({
  address,
  place,
  timeZone,
  now,
  phone,
  tables,
  onAccountChange,
}: ViewProps): ReactElement => {
  const { range, set, metric, split } = address;
  const clock = { timeZone, now };
  const { failed, accounts, scope } = place;
  const { picked, focusSignal, pick, close } = usePickedRow();
  const answer = useTrends(metric, split, scope);
  const agentRows = useAgentRows(scope);
  const { data } = answer;
  const series = data === undefined ? [] : trendSeries(data);
  const rows = data === undefined ? [] : trendTableRows(data);
  const days = data === undefined ? [] : dayRows(data, series, timeZone);
  const agents = agentRows.data?.lens === 'agents' ? agentInfosOf(agentRows.data.rows) : null;
  const splitTable = data === undefined ? undefined : splitSpec(data, agents, timeZone);
  const dayTable = data === undefined ? undefined : daySpec(data, series);

  return (
    <>
      {failed === null ? null : <Note>{failed}</Note>}
      {data === undefined ? null : <TrendsTiles data={data} timeZone={timeZone} />}
      <TabToolbar
        range={range}
        onRangeChange={(next) => set({ range: next === 'week' ? null : next })}
        accounts={accounts}
        accountId={scope.accountId}
        onAccountChange={(next) => {
          close();
          onAccountChange(next);
        }}
      >
        <SegmentedControl
          aria-label="Metric"
          framed
          value={metric}
          onValueChange={(next) => {
            close();
            set({ metric: next === 'tokens' ? null : next });
          }}
          segments={metricLabels()}
        />
        <SegmentedControl
          aria-label="Split by"
          framed
          value={split}
          onValueChange={(next) => {
            close();
            set({ split: next === 'agent' ? null : next });
          }}
          segments={trendSplits.map((one) => ({ value: one, label: splitLabels[one] }))}
        />
      </TabToolbar>
      {answer.error === null ? null : <Note>{readFailure(answer.error)}</Note>}
      {data === undefined && answer.error === null ? <Loading label="Loading trends" /> : null}
      {data === undefined || splitTable === undefined || dayTable === undefined ? null : (
        <>
          <TrendsChart data={data} timeZone={timeZone} />
          <TabTable<TrendTableRow>
            spec={splitTable}
            rows={rows}
            {...tableState(tables, picked, splitTable.id)}
            onSelect={(key) =>
              pick(splitTable.id, key, rows.find((row) => row.key === key)?.name ?? key)
            }
            phone={phone}
            clock={clock}
          />
          <TabTable<DayRow>
            spec={dayTable}
            rows={days}
            {...tableState(tables, picked, dayTable.id)}
            onSelect={(key) =>
              pick(dayTable.id, key, days.find((row) => row.key === key)?.name ?? key)
            }
            phone={phone}
            clock={clock}
          />
        </>
      )}
      <AsideSlot
        label={picked === null ? 'Where the figures come from' : `${picked.name} details`}
        detailOpen={picked !== null}
      >
        {splitTable === undefined || dayTable === undefined ? (
          <TabAbout
            about={trendsAbout.map((text) => (
              <Hint key={text}>{text}</Hint>
            ))}
          />
        ) : (
          <TrendsAside
            picked={picked}
            split={splitTable}
            day={dayTable}
            rows={rows}
            days={days}
            side={{
              tabName: 'Trends',
              rangeWords: rangeWords[range],
              onClose: close,
              phone,
              focusSignal,
              clock,
            }}
          />
        )}
      </AsideSlot>
    </>
  );
};
