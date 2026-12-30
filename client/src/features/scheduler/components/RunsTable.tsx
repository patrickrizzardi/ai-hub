import { plural } from '@/lib/words';
import type { ScheduledRunView } from '@shared/validation/Scheduler';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { Link } from 'react-router';

import { SortableTableHeader } from '@/components/ui/SortableTableHeader';
import { cx } from '@/lib/cx';
import type { SortCell, SortState } from '@/lib/sort';
import { sortByCell } from '@/lib/sort';
import { formatTokens } from '@/lib/tokens';

import { linkClass } from '../../inbox/components/DetailParts';
import { sessionPath } from '../../notes/components/CleanupSlot';
import { contextShare, outcomeLabels, statusWord } from '../logic/history';
import { formatDuration, shortMoment } from '../logic/words';
import { ContextShare } from './ContextShare';
import { OutcomeChip } from './OutcomeChip';
import { RunStatus } from './RunStatus';
import { bodyCell, headCell, numberCell, tableClass } from './tableStyles';

const newestFirst = (left: ScheduledRunView, right: ScheduledRunView): number =>
  Date.parse(right.dueAt) - Date.parse(left.dueAt) || right.id - left.id;

const column = (
  value: (run: ScheduledRunView) => number | string,
  kind: 'number' | 'text',
): SortCell<ScheduledRunView> => ({ value, kind, tieBreak: newestFirst });

// a figure a run does not have (a skipped run's tokens) is NaN, which sorts below the rest either way
const columns: Readonly<Record<string, SortCell<ScheduledRunView>>> = {
  job: column((run) => run.jobName, 'text'),
  started: column((run) => Date.parse(run.dueAt), 'number'),
  duration: column((run) => run.durationMs ?? Number.NaN, 'number'),
  status: column((run) => statusWord(run), 'text'),
  outcome: column((run) => (run.outcome === null ? '' : outcomeLabels[run.outcome]), 'text'),
  agents: column((run) => run.agentCount ?? Number.NaN, 'number'),
  tokens: column((run) => run.totalTokens ?? Number.NaN, 'number'),
  context: column((run) => contextShare(run) ?? Number.NaN, 'number'),
};

const dash = <span className="text-dim">—</span>;

/** Phone: one card per run. */
const RunCards = ({
  runs,
  timeZone,
  now,
}: {
  readonly runs: ReadonlyArray<ScheduledRunView>;
  readonly timeZone: string;
  readonly now: Date;
}): ReactElement => (
  <ul className="m-0 grid list-none p-0">
    {runs.map((run) => (
      <li key={run.id} className="grid gap-1.5 border-t border-line px-4 py-3 text-ui">
        <div className="flex items-start justify-between gap-2">
          <b className="font-medium">{run.jobName}</b>
          {run.outcome === null ? null : <OutcomeChip outcome={run.outcome} />}
        </div>
        <div className="text-small text-dim">
          {shortMoment(run.dueAt, timeZone)}
          {run.durationMs === null ? null : ` · ${formatDuration(run.durationMs)}`} ·{' '}
          <RunStatus run={run} now={now} />
        </div>
        {run.agentCount === null ? null : (
          <div className="font-mono text-small">
            {plural(run.agentCount, 'agent')} · {formatTokens(run.totalTokens)} tokens · max context{' '}
            <ContextShare run={run} />
          </div>
        )}
        {run.sessionId === null ? null : (
          <Link to={sessionPath(run.sessionId)} className={cx(linkClass, 'text-label')}>
            Open the session
          </Link>
        )}
      </li>
    ))}
  </ul>
);

/**
 * One row per run (docs/mockups frame 10): the job, when it started and how long it took, its
 * status and outcome, how many agents took part, the tokens of the whole dispatch tree, the
 * largest context any one agent reached, and the session. A run still going shows its figures so
 * far. The loaded rows sort by their headers; a phone shows cards.
 */
export const RunsTable = ({
  runs,
  timeZone,
  now,
  phone,
}: {
  readonly runs: ReadonlyArray<ScheduledRunView>;
  readonly timeZone: string;
  readonly now: Date;
  readonly phone: boolean;
}): ReactElement => {
  const [sort, setSort] = useState<SortState>({ key: 'started', direction: 'desc' });
  const cell = columns[sort.key];
  const sorted = cell === undefined ? [...runs] : sortByCell(runs, cell, sort.direction);
  if (phone) {
    return <RunCards runs={sorted} timeZone={timeZone} now={now} />;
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
      align={kind === 'number' && key !== 'started' ? 'end' : 'start'}
      className={headCell}
      {...(tip === undefined ? {} : { tip })}
    />
  );
  return (
    <div className="overflow-x-auto">
      <table className={tableClass}>
        <thead>
          <tr>
            {header('Job', 'job', 'text')}
            {header('Started', 'started', 'number')}
            {header('Duration', 'duration', 'number')}
            {header('Status', 'status', 'text')}
            {header('Outcome', 'outcome', 'text')}
            {header('Agents', 'agents', 'number')}
            {header(
              'Tokens, whole run',
              'tokens',
              'number',
              'The job’s agent and every agent under it',
            )}
            {header(
              'Largest context',
              'context',
              'number',
              'The highest share of its context window any one agent reached',
            )}
            <th scope="col" className={headCell}>
              <span className="sr-only">Session</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((run) => (
            <tr key={run.id} className={cx(run.status !== 'ran' && 'text-dim')}>
              <td className={bodyCell}>{run.jobName}</td>
              <td className={bodyCell}>{shortMoment(run.dueAt, timeZone)}</td>
              <td className={cx(bodyCell, numberCell)}>
                {run.durationMs === null ? dash : formatDuration(run.durationMs)}
              </td>
              <td className={bodyCell}>
                <RunStatus run={run} now={now} />
              </td>
              <td className={bodyCell}>
                {run.outcome === null ? dash : <OutcomeChip outcome={run.outcome} />}
              </td>
              <td className={cx(bodyCell, numberCell)}>{run.agentCount ?? dash}</td>
              <td className={cx(bodyCell, numberCell)}>
                {run.totalTokens === null ? dash : formatTokens(run.totalTokens)}
              </td>
              <td className={cx(bodyCell, numberCell)}>
                <ContextShare run={run} />
              </td>
              <td className={bodyCell}>
                {run.sessionId === null ? null : (
                  <Link to={sessionPath(run.sessionId)} className={linkClass}>
                    Session
                  </Link>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};
