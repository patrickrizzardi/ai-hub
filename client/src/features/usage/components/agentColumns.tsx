import type { TokensPerPercent } from '@shared/validation/PlanLimits';
import type { AgentUsageRow, UsageBuckets } from '@shared/validation/UsageStats';
import type { ReactElement, ReactNode } from 'react';

import { Tooltip } from '@/components/ui/Tooltip';
import { formatUsdMicros } from '@/lib/duration';

import { weekShareTip } from '../logic/estimate';
import type { AgentColumn } from '../logic/agents';
import { formatUsageSecs, formatUsageTokens, formatWeekShare } from '../logic/format';
import { perRunHeads, perRunValue } from '../logic/perRun';
import type { ColumnMeta } from '../logic/tableColumns';
import { ModelChip } from './ModelChip';

/*
 * The Agents lens's columns (docs/mockups/usage.html, `COLS.agents`): the label, the header's
 * tooltip, the cell, and for the Columns menu the figure a column is a variant of and whether it
 * shows at first. The "Reviewers and verifiers" group is the last four. Per-run tokens and time
 * come in as an average, a median and a 95th percentile, off until the menu turns them on.
 */

export interface AgentTableColumn extends ColumnMeta {
  readonly key: AgentColumn | 'spark';
  readonly number: boolean;
  readonly reviewer: boolean;
  readonly tip?: string;
  readonly cell: (row: AgentUsageRow) => ReactNode;
  readonly className?: string;
}

const bucketLabels = (buckets: UsageBuckets, timeZone: string): Array<string> => {
  const hourly = buckets.size === 'hour';
  const format = new Intl.DateTimeFormat(
    'en-GB',
    hourly
      ? { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }
      : { timeZone, weekday: 'short', day: 'numeric', month: 'short' },
  );
  const from = Date.parse(buckets.start);
  const step = hourly ? 3_600_000 : 86_400_000;
  return Array.from({ length: buckets.count }, (_, index) =>
    format.format(new Date(from + index * step)),
  );
};

const Spark = ({
  counts,
  labels,
  hourly,
}: {
  readonly counts: ReadonlyArray<number>;
  readonly labels: ReadonlyArray<string>;
  readonly hourly: boolean;
}): ReactElement => {
  const width = 60;
  const height = 18;
  const most = Math.max(1, ...counts);
  const step = width / Math.max(1, counts.length);
  const unit = hourly ? 'hour' : 'day';
  const tip =
    counts.length <= 14
      ? `Runs per ${unit}: ${counts.map((count, index) => `${labels[index] ?? ''} ${count}`).join(', ')}`
      : `Runs per ${unit} across ${counts.length} ${unit}s, most ${most} in one`;
  return (
    <Tooltip content={tip}>
      <svg
        role="img"
        aria-label={tip}
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        className="block"
      >
        {counts.map((count, index) => {
          const bar = count > 0 ? Math.max(2, (count / most) * height) : 1;
          return (
            <rect
              key={index}
              x={(index * step + 0.5).toFixed(1)}
              y={(height - bar).toFixed(1)}
              width={Math.max(1, step - 1.5).toFixed(1)}
              height={bar.toFixed(1)}
              className={count > 0 ? 'fill-acc opacity-75' : 'fill-surface-2'}
            />
          );
        })}
      </svg>
    </Tooltip>
  );
};

const NotAReviewer = ({ tip = false }: { readonly tip?: boolean }): ReactElement => {
  const dot = <span className="text-faint">·</span>;
  return tip ? <Tooltip content="Not a reviewer">{dot}</Tooltip> : dot;
};

const reviewerFigure = (
  row: AgentUsageRow,
  figure: (reviewer: NonNullable<AgentUsageRow['reviewer']>) => string | number,
  tip = false,
): ReactElement | string | number =>
  row.reviewer === null ? <NotAReviewer tip={tip} /> : figure(row.reviewer);

/** A per-run column: the spread's figure, or a faint dot for a row sent without one. */
const perRunColumn = (
  key: 'tokensMedian' | 'tokensP95' | 'secsMedian' | 'secsP95',
): AgentTableColumn => {
  const head = perRunHeads[key];
  return {
    key,
    label: head.label,
    figure: head.figure,
    defaultOn: false,
    number: true,
    reviewer: false,
    tip: head.tip,
    cell: (row) => {
      const value = perRunValue(row, key);
      if (value === null) {
        return <span className="text-faint">·</span>;
      }
      return head.of === 'tokens' ? formatUsageTokens(value) : formatUsageSecs(value);
    },
  };
};

export const agentTableColumns = (
  per: TokensPerPercent | null,
  buckets: UsageBuckets,
  timeZone: string,
): ReadonlyArray<AgentTableColumn> => {
  const labels = bucketLabels(buckets, timeZone);
  return [
    {
      key: 'name',
      label: 'Agent',
      number: false,
      reviewer: false,
      cell: (row) => (
        <span className="flex min-w-0 items-center gap-2">
          <b className="truncate font-medium">{row.name}</b>
          <ModelChip row={row} />
        </span>
      ),
    },
    { key: 'runs', label: 'Runs', number: true, reviewer: false, cell: (row) => row.runs },
    {
      key: 'spark',
      label: buckets.size === 'hour' ? 'Per hour' : 'Per day',
      menuLabel: 'Runs per day',
      number: false,
      reviewer: false,
      tip: 'Runs per day across the range; per hour for Today',
      cell: (row) => <Spark counts={row.spark} labels={labels} hourly={buckets.size === 'hour'} />,
    },
    {
      key: 'tokens',
      label: 'Tokens',
      figure: { name: 'Tokens', stat: 'total' },
      number: true,
      reviewer: false,
      tip: 'Every token the agent used: input, output, cache reads and cache writes; thinking is part of output',
      cell: (row) => (
        <Tooltip content={`${Math.round(row.share * 100)}% of all tokens in this range`}>
          <span className="grid justify-items-end gap-1">
            <span>{formatUsageTokens(row.tokens)}</span>
            <span className="h-[3px] w-14 overflow-hidden rounded-round bg-surface-2">
              <i
                className="block h-full rounded-round bg-acc"
                style={{ width: `${(row.share * 100).toFixed(1)}%` }}
              />
            </span>
          </span>
        </Tooltip>
      ),
    },
    {
      key: 'ofWeek',
      label: 'Of week',
      number: true,
      reviewer: false,
      tip: weekShareTip(per),
      className: 'text-dim',
      cell: (row) =>
        formatWeekShare(row.tokens, per) ?? <span className="text-faint">learning</span>,
    },
    {
      key: 'secs',
      label: 'Time',
      figure: { name: 'Time', stat: 'total' },
      number: true,
      reviewer: false,
      tip: 'Wall time of every run added up',
      cell: (row) => formatUsageSecs(row.secs),
    },
    {
      key: 'secsPerRun',
      label: 'Per run',
      figure: { name: 'Time', stat: 'avg' },
      number: true,
      reviewer: false,
      tip: 'Average wall time of one run',
      cell: (row) => formatUsageSecs(row.secsPerRun),
    },
    {
      key: 'tokensPerRun',
      label: perRunHeads.tokensAvg.label,
      figure: perRunHeads.tokensAvg.figure,
      defaultOn: false,
      number: true,
      reviewer: false,
      tip: perRunHeads.tokensAvg.tip,
      cell: (row) => formatUsageTokens(row.tokensPerRun),
    },
    perRunColumn('tokensMedian'),
    perRunColumn('tokensP95'),
    perRunColumn('secsMedian'),
    perRunColumn('secsP95'),
    {
      key: 'cost',
      label: 'Cost',
      number: true,
      reviewer: false,
      tip: 'Estimated at API prices; your subscription is not billed per token',
      className: 'text-faint',
      cell: (row) => formatUsdMicros(row.costMicros),
    },
    {
      key: 'findings',
      label: 'Findings',
      number: true,
      reviewer: true,
      tip: 'Problems the reviewer reported, every round counted',
      cell: (row) => reviewerFigure(row, (reviewer) => reviewer.findings, true),
    },
    {
      key: 'perRun',
      label: 'Per run',
      menuLabel: 'Findings per run',
      number: true,
      reviewer: true,
      tip: 'Findings divided by finished runs',
      cell: (row) => reviewerFigure(row, (reviewer) => reviewer.perRun?.toFixed(2) ?? '·'),
    },
    {
      key: 'foundAny',
      label: 'Found any',
      number: true,
      reviewer: true,
      tip: 'Share of finished runs that reported at least one finding',
      cell: (row) =>
        reviewerFigure(row, (reviewer) =>
          reviewer.foundAny === null ? '·' : `${Math.round(reviewer.foundAny * 100)}%`,
        ),
    },
    {
      key: 'rounds',
      label: 'Rounds',
      menuLabel: 'Rounds to pass',
      number: true,
      reviewer: true,
      tip: 'Rounds before it passed: on the tasks it reviewed, how many rounds it ran, on average',
      cell: (row) => reviewerFigure(row, (reviewer) => reviewer.rounds?.toFixed(1) ?? '·'),
    },
  ];
};
