import type { JobStatsRow, ScheduledJobView } from '@shared/validation/Scheduler';
import type { ReactElement } from 'react';
import { useState } from 'react';

import { SortableTableHeader } from '@/components/ui/SortableTableHeader';
import { cx } from '@/lib/cx';
import type { SortCell, SortState } from '@/lib/sort';
import { sortByCell } from '@/lib/sort';
import { formatTokens } from '@/lib/tokens';

import { splitOf } from '../logic/history';
import { bodyCell, headCell, numberCell, tableClass } from './tableStyles';

const column = (
  value: (row: JobStatsRow) => number | string,
  kind: 'number' | 'text',
): SortCell<JobStatsRow> => ({
  value,
  kind,
  tieBreak: (left, right) => left.jobName.localeCompare(right.jobName),
});

// a job with no settled run has no average: it sorts below the rest
const columns: Readonly<Record<string, SortCell<JobStatsRow>>> = {
  job: column((row) => row.jobName, 'text'),
  runs: column((row) => row.counts.runs, 'number'),
  nothingFound: column((row) => row.counts.nothingFound, 'number'),
  reportedFindings: column((row) => row.counts.reportedFindings, 'number'),
  madeChanges: column((row) => row.counts.madeChanges, 'number'),
  unfinished: column((row) => row.counts.unfinished, 'number'),
  averageTokens: column((row) => row.counts.averageTokens ?? Number.NaN, 'number'),
  skipped: column((row) => row.counts.skipped, 'number'),
  missed: column((row) => row.counts.missed, 'number'),
};

/** Sorts the rows by a header's key; an unknown key (never sent by a header) keeps the order. */
const sortedRows = (rows: ReadonlyArray<JobStatsRow>, sort: SortState): Array<JobStatsRow> => {
  const cell = columns[sort.key];
  return cell === undefined ? [...rows] : sortByCell(rows, cell, sort.direction);
};

const SplitBar = ({ counts }: { readonly counts: JobStatsRow['counts'] }): ReactElement => {
  const split = splitOf(counts);
  return (
    <span aria-hidden="true" className="flex h-2 w-24 overflow-hidden rounded-chip bg-surface-3">
      <i className="bg-idle" style={{ width: `${split.nothingFound}%` }} />
      <i className="bg-warn" style={{ width: `${split.reportedFindings}%` }} />
      <i className="bg-ok" style={{ width: `${split.madeChanges}%` }} />
    </span>
  );
};

/** A job that is deleted has no id: its runs are one row per name, shown as plain text. */
const DELETED_JOB = 'job deleted';
const rowKey = (row: JobStatsRow): string =>
  row.jobId === null ? `deleted:${row.jobName}` : String(row.jobId);

/** Desktop: the job's name, which filters the runs below to it, and its agent. */
const DeskJobPick = ({
  row,
  jobId,
  agent,
  selected,
  onPick,
}: {
  readonly row: JobStatsRow;
  readonly jobId: number;
  readonly agent: string | null;
  readonly selected: boolean;
  readonly onPick: (jobId: number) => void;
}): ReactElement => (
  <>
    <button
      type="button"
      aria-pressed={selected}
      onClick={() => onPick(jobId)}
      className="cursor-pointer border-0 bg-transparent p-0 text-left text-label font-medium text-fg hover:text-acc"
    >
      {row.jobName}
    </button>
    {agent === null ? null : <span className="text-dim"> · {agent}</span>}
  </>
);

/** Phone: the job's name, which filters the runs below to it, and its agent. */
const PhoneJobPick = ({
  row,
  jobId,
  agent,
  selected,
  onPick,
}: {
  readonly row: JobStatsRow;
  readonly jobId: number;
  readonly agent: string | null;
  readonly selected: boolean;
  readonly onPick: (jobId: number) => void;
}): ReactElement => (
  <button
    type="button"
    aria-pressed={selected}
    onClick={() => onPick(jobId)}
    className="min-h-11 max-w-full justify-self-start border-0 bg-transparent p-0 text-left text-row font-medium [overflow-wrap:anywhere] text-fg"
  >
    {row.jobName}
    {agent === null ? null : <span className="font-normal text-dim"> · {agent}</span>}
  </button>
);

const Legend = (): ReactElement => (
  <div className="flex flex-wrap gap-3 px-4 pt-2 pb-3.5 text-meta text-dim">
    <span>
      <i className="mr-1.5 inline-block size-[7px] rounded-round bg-idle align-middle" />
      Nothing found
    </span>
    <span>
      <i className="mr-1.5 inline-block size-[7px] rounded-round bg-warn align-middle" />
      Reported findings
    </span>
    <span>
      <i className="mr-1.5 inline-block size-[7px] rounded-round bg-ok align-middle" />
      Made changes
    </span>
    <span>Skipped and missed runs have no outcome and are not in the split or the average.</span>
  </div>
);

/** Phone: one card per job: its name, the three counts, runs and the average tokens. */
const JobCards = ({
  rows,
  agentOf,
  selectedJobId,
  onPick,
}: {
  readonly rows: ReadonlyArray<JobStatsRow>;
  readonly agentOf: (jobId: number) => string | null;
  readonly selectedJobId: number | null;
  readonly onPick: (jobId: number) => void;
}): ReactElement => (
  <ul className="m-0 grid list-none grid-cols-[minmax(0,1fr)] p-0">
    {rows.map((row) => (
      <li
        key={rowKey(row)}
        className="grid grid-cols-[minmax(0,1fr)] gap-1.5 border-t border-line px-4 py-3 text-ui"
      >
        {row.jobId === null ? (
          <span className="max-w-full justify-self-start text-row font-medium [overflow-wrap:anywhere] text-fg">
            {row.jobName}
            <span className="font-normal text-dim"> · {DELETED_JOB}</span>
          </span>
        ) : (
          <PhoneJobPick
            row={row}
            jobId={row.jobId}
            agent={agentOf(row.jobId)}
            selected={selectedJobId === row.jobId}
            onPick={onPick}
          />
        )}
        <SplitBar counts={row.counts} />
        <dl className="m-0 grid grid-cols-3 gap-x-3 gap-y-1.5 text-label">
          {(
            [
              ['Runs', String(row.counts.runs)],
              ['Nothing found', String(row.counts.nothingFound)],
              ['Reported findings', String(row.counts.reportedFindings)],
              ['Made changes', String(row.counts.madeChanges)],
              ['Avg tokens', formatTokens(row.counts.averageTokens)],
              ['Skipped · missed', `${row.counts.skipped} · ${row.counts.missed}`],
            ] as const
          ).map(([label, value]) => (
            <div key={label} className="grid gap-0.5">
              <dt className="text-meta text-dim">{label}</dt>
              <dd className="m-0 font-mono">{value}</dd>
            </div>
          ))}
        </dl>
      </li>
    ))}
  </ul>
);

/**
 * The By job table (docs/mockups frame 10): per job, its runs, what they turned up as three plain
 * counts, a split bar of the three, the average tokens of a settled run, and the skipped and
 * missed runs, which have no outcome and stay out of the split and the average. Clicking a job
 * filters the runs below to it. A phone shows cards.
 */
export const ByJobTable = ({
  rows,
  jobs,
  phone,
  selectedJobId,
  onPick,
}: {
  readonly rows: ReadonlyArray<JobStatsRow>;
  readonly jobs: ReadonlyArray<ScheduledJobView>;
  readonly phone: boolean;
  readonly selectedJobId: number | null;
  readonly onPick: (jobId: number) => void;
}): ReactElement => {
  const [sort, setSort] = useState<SortState>({ key: 'averageTokens', direction: 'desc' });
  const sorted = sortedRows(rows, sort);
  const agentOf = (jobId: number): string | null =>
    jobs.find((job) => job.id === jobId)?.agentName ?? null;
  if (phone) {
    return (
      <>
        <JobCards rows={sorted} agentOf={agentOf} selectedJobId={selectedJobId} onPick={onPick} />
        <Legend />
      </>
    );
  }
  const header = (
    label: string,
    key: string,
    kind: 'number' | 'text',
    tip?: string,
  ): ReactElement => (
    <SortableTableHeader
      as="th"
      label={label}
      sortKey={key}
      kind={kind}
      sort={sort}
      onSortChange={setSort}
      align={kind === 'number' ? 'end' : 'start'}
      className={headCell}
      {...(tip === undefined ? {} : { tip })}
    />
  );
  return (
    <>
      <div className="overflow-x-auto">
        <table aria-label="By job" className={tableClass}>
          <thead>
            <tr>
              {header('Job', 'job', 'text')}
              {header('Runs', 'runs', 'number')}
              {header('Nothing found', 'nothingFound', 'number')}
              {header('Reported findings', 'reportedFindings', 'number')}
              {header('Made changes', 'madeChanges', 'number')}
              <th scope="col" className={headCell}>
                Split
              </th>
              {header(
                'Failed or no report',
                'unfinished',
                'number',
                'Runs that failed, or ended with no outcome line',
              )}
              {header(
                'Avg tokens',
                'averageTokens',
                'number',
                'Tokens of the whole run, averaged over the runs that ended',
              )}
              {header('Skipped', 'skipped', 'number')}
              {header('Missed', 'missed', 'number')}
            </tr>
          </thead>
          <tbody>
            {sorted.map((row) => (
              <tr key={rowKey(row)} className={cx(selectedJobId === row.jobId && 'bg-hover')}>
                <td className={bodyCell}>
                  {row.jobId === null ? (
                    <>
                      <span className="text-label font-medium text-fg">{row.jobName}</span>
                      <span className="text-dim"> · {DELETED_JOB}</span>
                    </>
                  ) : (
                    <DeskJobPick
                      row={row}
                      jobId={row.jobId}
                      agent={agentOf(row.jobId)}
                      selected={selectedJobId === row.jobId}
                      onPick={onPick}
                    />
                  )}
                </td>
                <td className={cx(bodyCell, numberCell)}>{row.counts.runs}</td>
                <td className={cx(bodyCell, numberCell)}>{row.counts.nothingFound}</td>
                <td className={cx(bodyCell, numberCell)}>{row.counts.reportedFindings}</td>
                <td className={cx(bodyCell, numberCell)}>{row.counts.madeChanges}</td>
                <td className={bodyCell}>
                  <SplitBar counts={row.counts} />
                </td>
                <td className={cx(bodyCell, numberCell, row.counts.unfinished > 0 && 'text-warn')}>
                  {row.counts.unfinished}
                </td>
                <td className={cx(bodyCell, numberCell)}>
                  {formatTokens(row.counts.averageTokens)}
                </td>
                <td className={cx(bodyCell, numberCell, row.counts.skipped > 0 && 'text-warn')}>
                  {row.counts.skipped}
                </td>
                <td className={cx(bodyCell, numberCell)}>{row.counts.missed}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Legend />
    </>
  );
};
