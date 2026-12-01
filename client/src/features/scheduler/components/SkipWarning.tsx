import type { ScheduledJobView } from '@shared/validation/Scheduler';
import type { ReactElement } from 'react';
import { Link } from 'react-router';

import { Banner } from '@/components/ui/Banner';
import { linkClass } from '../../inbox/components/DetailParts';
import { sessionPath } from '../../notes/components/CleanupSlot';
import { runningFor, shortMoment } from '../logic/words';

const BlockedByRun = ({
  warning,
  timeZone,
  now,
}: {
  readonly warning: NonNullable<ScheduledJobView['warning']>;
  readonly timeZone: string;
  readonly now: Date;
}): ReactElement => (
  <>
    {warning.blockedByStartedAt === null
      ? 'the run before it was still waiting for a free place'
      : `the run before it was still going (started ${shortMoment(warning.blockedByStartedAt, timeZone)}, ${runningFor(warning.blockedByStartedAt, now)} ago)`}
    {warning.blockedBySessionId === null ? null : (
      <>
        {' · '}
        <Link to={sessionPath(warning.blockedBySessionId)} className={linkClass}>
          Open its session
        </Link>
      </>
    )}
    . A job never runs twice at once, so the next run waits for the last one to end.
  </>
);

/**
 * The warning a job carries while its latest run was skipped (docs/mockups frame 8): which run was
 * skipped, why (a run still going, or the hub's reason such as Pause all was on), how long the run in its way has been going, and a link to that run's session.
 */
export const SkipWarning = ({
  warning,
  timeZone,
  now,
}: {
  readonly warning: NonNullable<ScheduledJobView['warning']>;
  readonly timeZone: string;
  readonly now: Date;
}): ReactElement => (
  <Banner tone="warn" role="status">
    <b>The run due {shortMoment(warning.dueAt, timeZone)} was skipped:</b>{' '}
    {warning.reason === null ? (
      <BlockedByRun warning={warning} now={now} timeZone={timeZone} />
    ) : (
      `${warning.reason}, so nothing started.`
    )}
  </Banner>
);
