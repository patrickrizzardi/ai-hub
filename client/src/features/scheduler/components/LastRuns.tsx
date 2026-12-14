import type { ReactElement } from 'react';
import { Link } from 'react-router';

import { Spinner } from '@/components/ui/Spinner';
import { formatTokens } from '@/lib/tokens';
import { describeFailure } from '@/lib/failure';
import { useNow } from '@/lib/clock';
import { linkClass } from '../../inbox/components/DetailParts';
import { sessionPath } from '../../notes/components/CleanupSlot';
import { useJobRuns } from '../api/queries';
import { formatDuration, shortMoment } from '../logic/words';
import { OutcomeChip } from './OutcomeChip';
import { RunStatus } from './RunStatus';
import { bodyCell, headCell, numberCell, tableClass } from './tableStyles';

/** How many of a job's latest runs the editor lists. */
export const LAST_RUNS = 3;

/** The job's three latest runs, with a link to all of them in History (docs/mockups frame 8). */
export const LastRuns = ({
  jobId,
  timeZone,
}: {
  readonly jobId: number;
  readonly timeZone: string;
}): ReactElement => {
  const runs = useJobRuns(jobId, LAST_RUNS, true);
  const now = new Date(useNow());
  return (
    <section aria-label="Last runs" className="grid gap-2">
      <h3 className="m-0 font-mono text-small tracking-[0.06em] text-dim uppercase">Last runs</h3>
      {runs.isPending ? <Spinner label="Loading the last runs" size={16} /> : null}
      {runs.isError ? (
        <p role="alert" className="m-0 text-ui text-warn">
          The last runs did not load. {describeFailure(runs.error).message}
        </p>
      ) : null}
      {runs.isSuccess && runs.data.length === 0 ? (
        <p className="m-0 text-ui text-dim">No runs yet. Run now starts one at once.</p>
      ) : null}
      {runs.isSuccess && runs.data.length > 0 ? (
        <div className="overflow-x-auto">
          <table className={tableClass}>
            <thead>
              <tr>
                <th className={headCell}>Started</th>
                <th className={headCell}>Status</th>
                <th className={headCell}>Outcome</th>
                <th className={`${headCell} text-right`}>Tokens</th>
                <th className={headCell}>
                  <span className="sr-only">Session</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {runs.data.map((run) => (
                <tr key={run.id}>
                  <td className={bodyCell}>{shortMoment(run.dueAt, timeZone)}</td>
                  <td className={bodyCell}>
                    <RunStatus run={run} now={now} withReason={false} />
                    {run.durationMs === null ? null : ` · ${formatDuration(run.durationMs)}`}
                  </td>
                  <td className={bodyCell}>
                    {run.outcome === null ? (
                      <span className="text-dim">—</span>
                    ) : (
                      <OutcomeChip outcome={run.outcome} />
                    )}
                  </td>
                  <td className={`${bodyCell} ${numberCell}`}>
                    {run.totalTokens === null ? (
                      <span className="text-dim">—</span>
                    ) : (
                      formatTokens(run.totalTokens)
                    )}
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
      ) : null}
      <Link to={`/scheduler?tab=history&job=${jobId}`} className={`${linkClass} text-label`}>
        All runs of this job in History
      </Link>
    </section>
  );
};
