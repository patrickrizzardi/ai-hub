import type { TokensPerPercent } from '@shared/validation/PlanLimits';
import type { AgentUsageRow, UsageBuckets } from '@shared/validation/UsageStats';
import type { KeyboardEvent, ReactElement, ReactNode } from 'react';

import { Badge } from '@/components/ui/Badge';
import { SortableTableHeader } from '@/components/ui/SortableTableHeader';
import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';
import { formatUsdMicros } from '@/lib/duration';
import type { SortState } from '@/lib/sort';

import { weekShareTip } from '../logic/estimate';
import type { AgentColumn } from '../logic/agents';
import { agentColumnKind } from '../logic/agents';
import { formatUsageSecs, formatUsageTokens, formatWeekShare } from '../logic/format';
import { EmptyAnnouncement } from './Notes';
import { cellSpacing, headCell } from './tableStyles';

/*
 * The Agents lens's table (docs/mockups/usage.html, `table.t` with the agents' columns): one row per
 * agent that ran in the range, a "Reviewers and verifiers" column group on the right, and a click,
 * Enter or Space on a row opening its detail.
 */

export const ModelChip = ({
  row,
}: {
  readonly row: Pick<AgentUsageRow, 'model' | 'effort'>;
}): ReactElement => (
  <Tooltip content="Model and reasoning effort">
    <Badge size="sm">
      {row.model} · {row.effort}
    </Badge>
  </Tooltip>
);

const spacing = cellSpacing;
const reviewerHead = 'bg-acc-rev-head';
const reviewerCell = 'bg-acc-rev';
const groupEdge = 'shadow-[inset_1px_0_0_var(--color-acc-hair)]';

const NotAReviewer = ({ tip = false }: { readonly tip?: boolean }): ReactElement => {
  const dot = <span className="text-faint">·</span>;
  return tip ? <Tooltip content="Not a reviewer">{dot}</Tooltip> : dot;
};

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

interface Column {
  readonly key: AgentColumn | 'spark';
  readonly label: string;
  readonly number: boolean;
  readonly reviewer: boolean;
  readonly tip?: string;
  readonly cell: (row: AgentUsageRow) => ReactNode;
  readonly className?: string;
}

interface AgentsTableProps {
  readonly rows: ReadonlyArray<AgentUsageRow>;
  /** How many rows the range has before the search and chips: says why the list is empty. */
  readonly total: number;
  readonly buckets: UsageBuckets;
  readonly per: TokensPerPercent | null;
  readonly timeZone: string;
  readonly sort: SortState;
  readonly onSortChange: (sort: SortState) => void;
  readonly openId: number | null;
  readonly onOpen: (agentId: number) => void;
}

export const AgentsTable = ({
  rows,
  total,
  buckets,
  per,
  timeZone,
  sort,
  onSortChange,
  openId,
  onOpen,
}: AgentsTableProps): ReactElement => {
  const labels = bucketLabels(buckets, timeZone);
  const reviewerFigure = (
    row: AgentUsageRow,
    figure: (reviewer: NonNullable<AgentUsageRow['reviewer']>) => string | number,
    tip = false,
  ): ReactElement | string | number =>
    row.reviewer === null ? <NotAReviewer tip={tip} /> : figure(row.reviewer);
  const columns: ReadonlyArray<Column> = [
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
      number: false,
      reviewer: false,
      tip: 'Runs per day across the range; per hour for Today',
      cell: (row) => <Spark counts={row.spark} labels={labels} hourly={buckets.size === 'hour'} />,
    },
    {
      key: 'tokens',
      label: 'Tokens',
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
      number: true,
      reviewer: false,
      tip: 'Wall time of every run added up',
      cell: (row) => formatUsageSecs(row.secs),
    },
    {
      key: 'secsPerRun',
      label: 'Per run',
      number: true,
      reviewer: false,
      tip: 'Average wall time of one run',
      cell: (row) => formatUsageSecs(row.secsPerRun),
    },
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
      number: true,
      reviewer: true,
      tip: 'Rounds before it passed: on the tasks it reviewed, how many rounds it ran, on average',
      cell: (row) => reviewerFigure(row, (reviewer) => reviewer.rounds?.toFixed(1) ?? '·'),
    },
  ];
  const plain = columns.filter((column) => !column.reviewer).length;
  const firstReviewer = columns.findIndex((column) => column.reviewer);
  const edge = (index: number): string | false => index === firstReviewer && groupEdge;

  const onRowKey = (event: KeyboardEvent<HTMLTableRowElement>, agentId: number): void => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onOpen(agentId);
    }
  };

  const emptyText =
    total === 0
      ? 'No agent ran in this range.'
      : 'Nothing matches. Clear the search or pick another filter.';
  return (
    <>
      <table aria-label="Agents" className="w-full border-collapse text-ui leading-[1.5]">
        <thead>
          <tr>
            <th colSpan={plain} className="sticky top-0 z-[1] bg-region" aria-hidden="true" />
            <th
              colSpan={columns.length - plain}
              scope="colgroup"
              className={cx(
                'sticky top-0 z-[1] px-2.5 pt-[9px] pb-0 text-left font-mono text-micro leading-none font-medium tracking-[0.06em] text-acc-2 uppercase',
                reviewerHead,
                'shadow-[inset_0_2px_0_var(--color-acc-dash),inset_1px_0_0_var(--color-acc-hair)]',
              )}
            >
              Reviewers and verifiers
            </th>
          </tr>
          <tr>
            {columns.map((column, index) => {
              const placed = cx(
                headCell,
                'top-[19px]',
                spacing,
                column.reviewer && reviewerHead,
                edge(index),
              );
              if (column.key === 'spark') {
                return (
                  <th key={column.key} scope="col" className={placed}>
                    <Tooltip content={column.tip}>
                      <span>{column.label}</span>
                    </Tooltip>
                  </th>
                );
              }
              return (
                <SortableTableHeader
                  key={column.key}
                  as="th"
                  label={column.label}
                  sortKey={column.key}
                  kind={agentColumnKind(column.key)}
                  sort={sort}
                  onSortChange={onSortChange}
                  align={column.number ? 'end' : 'start'}
                  {...(column.tip === undefined ? {} : { tip: column.tip })}
                  className={placed}
                />
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={columns.length} className="px-[18px] py-10 text-center text-ui text-dim">
                <span aria-hidden="true">{emptyText}</span>
              </td>
            </tr>
          ) : null}
          {rows.map((row) => {
            const agentId = Number(row.key);
            const on = openId === agentId;
            return (
              <tr
                key={row.key}
                tabIndex={0}
                data-agent-row={row.key}
                aria-label={`${row.name}, open details`}
                {...(on ? { 'aria-current': 'true' as const } : {})}
                onClick={() => onOpen(agentId)}
                onKeyDown={(event) => onRowKey(event, agentId)}
                className="group cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc"
              >
                {columns.map((column, index) => (
                  <td
                    key={column.key}
                    className={cx(
                      spacing,
                      'border-b border-line py-2 whitespace-nowrap',
                      column.number && 'text-right font-mono tabular-nums',
                      column.className,
                      on
                        ? 'bg-hover'
                        : cx(column.reviewer && reviewerCell, 'group-hover:bg-surface-2'),
                      edge(index),
                      on && index === 0 && 'shadow-[inset_2px_0_0_var(--color-acc)]',
                    )}
                  >
                    {column.cell(row)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      <EmptyAnnouncement text={rows.length === 0 ? emptyText : null} />
    </>
  );
};
