import type { ScheduledRunView } from '@shared/validation/Scheduler';
import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

import { statusReason, statusWord } from '../logic/history';
import { runningFor } from '../logic/words';

const markOf = (status: ScheduledRunView['status'], going: boolean): string => {
  if (status === 'skipped') {
    return '⚠';
  }
  if (status === 'missed') {
    return '✕';
  }
  return going ? '●' : '✓';
};

/** What follows the status word for a run that is going: how long, or what it waits for. */
const detailOf = (run: Pick<ScheduledRunView, 'phase' | 'startedAt'>, now: Date): string => {
  if (run.phase === 'running' && run.startedAt !== null) {
    return ` · ${runningFor(run.startedAt, now)}`;
  }
  return run.phase === 'waiting' ? ' · for a free place' : '';
};

/**
 * A run's status as a mark and words ("✓ Ran", "⚠ Skipped · last run still going", "✕ Missed · the
 * hub was down"), so colour is never the only signal. A run still going reads "Running · 6 min".
 */
export const RunStatus = ({
  run,
  now,
  withReason = true,
}: {
  readonly run: Pick<ScheduledRunView, 'status' | 'phase' | 'startedAt' | 'skipReason'>;
  readonly now: Date;
  /** Add why a skipped or missed run did not run. */
  readonly withReason?: boolean;
}): ReactElement => {
  const reason = withReason ? statusReason(run) : null;
  const going = run.status === 'ran' && run.phase !== 'settled';
  const mark = markOf(run.status, going);
  const detail = detailOf(run, now);
  return (
    <span
      className={cx(
        run.status === 'skipped' && 'text-warn',
        run.status === 'missed' && 'text-crit',
        going && 'text-ok',
      )}
    >
      <span aria-hidden="true">{mark}</span> {statusWord(run)}
      {detail}
      {reason === null ? null : <span className="text-dim"> · {reason}</span>}
    </span>
  );
};
