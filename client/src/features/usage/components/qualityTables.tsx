import type { QualityLens, QualityWorker, RecurringFinding } from '@shared/validation/UsageCards';
import type { ReactElement } from 'react';

import { Badge } from '@/components/ui/Badge';

import type { AgentInfo, AgentInfos } from '../logic/agentInfos';
import { dayMonth, formatSigned } from '../logic/format';
import {
  recurringChips,
  recurringKey,
  reviewerChips,
  reviewerColumns,
  weekOf,
  workerChips,
  workerColumns,
} from '../logic/quality';
import type { DataColumn } from '../logic/tableColumns';
import { AgentName } from './ModelChip';
import { Spark } from './Spark';
import type { TabTableSpec } from './TabTable';

/*
 * The Quality tab's three tables as `TabTableSpec`s (docs/mockups/usage.html, `tabQuality`): each
 * worker's rework, each verifier lens's yield, and the findings raised again and again. The columns
 * and chips are `logic/quality.ts`; this adds how a row's name is drawn and the recurring table's
 * two small charts.
 */

export const workerSpec = (agents: AgentInfos): TabTableSpec<QualityWorker> => ({
  id: 'quality-worker',
  title: 'Rework per worker',
  sub: 'How often each worker’s cards come back from review. A low first-pass rate or many findings per card points at the worker’s definition.',
  searchNoun: 'workers',
  columns: workerColumns,
  chips: workerChips,
  sort: { key: 'tasks', direction: 'desc' },
  rowKey: (row) => row.key,
  rowName: (row) => row.name,
  nameCell: (row) => <AgentName name={row.name} info={agents?.get(row.key)} />,
  empty: 'No card of this account had its first review in this range.',
});

export const reviewerSpec = (
  models: ReadonlyMap<string, AgentInfo['model']> | null,
): TabTableSpec<QualityLens> => ({
  id: 'quality-reviewer',
  title: 'Reviewer yield',
  sub: 'Each verifier lens: how often it finds something, what a finding costs, and how much of what it finds is caught in the first round. The hub records no green-check runs, so no lens has a red rate.',
  searchNoun: 'reviewers',
  columns: reviewerColumns,
  chips: reviewerChips(models),
  sort: { key: 'findings', direction: 'desc' },
  rowKey: (row) => row.lens,
  rowName: (row) => row.lens,
  nameCell: (row) => <b className="truncate font-medium">{row.lens}</b>,
  empty: 'No verifier ran on this account’s cards in this range.',
});

/** What the recurring table draws its charts and markers against. */
export interface RecurringContext {
  /** Where the account's weekly window starts, in epoch milliseconds (`weekWindowStart`). */
  readonly windowStart: number;
  readonly now: number;
  readonly timeZone: string;
}

/** The week of the four a row's definition change falls in; null with no change, or one before them. */
export const changeWeek = (row: RecurringFinding, context: RecurringContext): number | null =>
  row.definitionChange === null
    ? null
    : weekOf(row.definitionChange.at, context.windowStart, context.now);

export const recurringSpec = (
  rows: ReadonlyArray<RecurringFinding>,
  context: RecurringContext,
): TabTableSpec<RecurringFinding> => {
  const columns: Array<DataColumn<RecurringFinding>> = [
    { key: 'name', label: 'Finding', format: 'text', value: (row) => row.text },
    { key: 'reviewer', label: 'Raised by', format: 'text', value: (row) => row.reviewer.name },
    {
      key: 'worker',
      label: 'Against',
      format: 'text',
      tip: 'The worker whose card it was raised on',
      value: (row) => row.worker.name,
    },
    {
      key: 'times',
      label: 'Times',
      format: 'count',
      tip: 'Times it was raised in this range; twice in one run counts twice',
      value: (row) => row.times,
    },
    {
      key: 'tasks',
      label: 'Tasks',
      format: 'count',
      tip: 'Different cards it was raised on in this range',
      value: (row) => row.tasks,
    },
    {
      key: 'first',
      label: 'First seen',
      format: 'when',
      defaultOn: false,
      tip: 'Its first raise in this range',
      value: (row) => Date.parse(row.firstAt),
    },
    {
      key: 'last',
      label: 'Last seen',
      format: 'when',
      tip: 'Its last raise in this range',
      value: (row) => Date.parse(row.lastAt),
    },
    {
      key: 'perWeek',
      label: 'Per week',
      format: 'text',
      sortable: false,
      tip: 'Times raised in each of the last four weeks, oldest first, the newest still running; whatever the range',
      value: (row) => row.perWeek.join(', '),
      cell: (row) => {
        const week = changeWeek(row, context);
        return (
          <Spark
            values={row.perWeek}
            mark={week}
            label={`Per week, oldest first: ${row.perWeek.join(', ')}${
              row.definitionChange === null
                ? ''
                : `. The line marks ${row.worker.name}’s definition change on ${dayMonth(row.definitionChange.at, context.timeZone)}`
            }`}
          />
        );
      },
    },
    {
      key: 'change',
      label: 'Change',
      format: 'signed',
      tip: 'The last two weeks against the two before. “Definition changed” marks a worker whose definition had an approved library change after the finding was first raised; a definition edited directly is not in that history and shows none',
      value: (row) => row.change,
      cell: (row) => (
        <>
          {formatSigned(row.change)}
          {row.definitionChange === null ? null : (
            <span className="block font-sans text-meta whitespace-nowrap text-faint">
              {`definition changed ${dayMonth(row.definitionChange.at, context.timeZone)}`}
            </span>
          )}
        </>
      ),
    },
  ];
  return {
    id: 'quality-recurring',
    title: 'Recurring findings',
    sub: 'The same finding raised more than once by one reviewer against one worker’s cards. Per week counts the last four weeks whatever the range, so a change to an agent’s definition shows as a fall. A definition edited directly is not in the library’s history, so it shows no marker.',
    searchNoun: 'findings',
    columns,
    chips: recurringChips(rows),
    sort: { key: 'times', direction: 'desc' },
    rowKey: recurringKey,
    rowName: (row) => row.text,
    searchText: (row) => `${row.text} ${row.reviewer.name} ${row.worker.name}`,
    nameCell: (row) => (
      <span className="max-w-[420px] min-w-0 [overflow-wrap:anywhere] whitespace-normal">
        {row.text}
      </span>
    ),
    chip: (row): ReactElement => (
      <Badge size="sm" className="flex-none">
        {`${row.times}×`}
      </Badge>
    ),
    empty: 'No finding was raised more than once in this range.',
  };
};
