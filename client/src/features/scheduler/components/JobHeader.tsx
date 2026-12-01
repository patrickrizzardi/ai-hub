import type { ScheduledJobView, ScheduledRunView } from '@shared/validation/Scheduler';
import type { ReactElement } from 'react';
import { Link } from 'react-router';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { Switch } from '@/components/ui/Switch';
import { describeFailure } from '@/lib/failure';
import { linkClass } from '../../inbox/components/DetailParts';
import { sessionPath } from '../../notes/components/CleanupSlot';
import { useRunNow, useUpdateJob } from '../api/queries';
import { runningFor } from '../logic/words';

/** The run of a job that is waiting for a place or going, among its latest runs. */
export const activeRunOf = (
  runs: ReadonlyArray<ScheduledRunView> | undefined,
): ScheduledRunView | undefined =>
  runs?.find((run) => run.status === 'ran' && run.phase !== 'settled' && run.phase !== null);

/** Run now and what it says: starting, running with a link to the session, or why it was refused. */
const RunNow = ({
  job,
  active,
  now,
}: {
  readonly job: ScheduledJobView;
  readonly active: ScheduledRunView | undefined;
  readonly now: Date;
}): ReactElement => {
  const runNow = useRunNow();
  const busy = runNow.isPending;
  const going = job.running;
  const session = job.runningSessionId ?? active?.sessionId ?? null;
  const startedAt = active?.startedAt ?? null;
  return (
    <div className="grid justify-items-end gap-1.5">
      <Button
        variant="secondary"
        aria-disabled={busy || going || undefined}
        title={going ? 'Already running' : undefined}
        onClick={() => {
          if (!busy && !going) {
            runNow.mutate(job.id);
          }
        }}
      >
        {busy ? <Spinner size={14} label="Starting" /> : <Icon name="play" size={13} />}
        {busy ? 'Starting…' : 'Run now'}
      </Button>
      {going ? (
        <span className="flex items-center gap-1.5 text-label">
          <span aria-hidden="true" className="size-[7px] rounded-round bg-ok" />
          {active?.phase === 'waiting'
            ? 'Waiting for a free place'
            : `Running${startedAt === null ? '' : ` · ${runningFor(startedAt, now)}`}`}
          {session === null ? null : (
            <>
              {' · '}
              <Link to={sessionPath(session)} className={linkClass}>
                Open the session
              </Link>
            </>
          )}
        </span>
      ) : null}
      {runNow.isError && !going ? (
        <p role="alert" className="m-0 max-w-[320px] text-right text-label text-crit">
          <span aria-hidden="true">✕ </span>Not started: {describeFailure(runNow.error).message}
        </p>
      ) : null}
    </div>
  );
};

/** The editor's top row: the job's name, the on/off switch and Run now. Both act at once. */
export const JobHeader = ({
  job,
  active,
  now,
}: {
  readonly job: ScheduledJobView;
  readonly active: ScheduledRunView | undefined;
  readonly now: Date;
}): ReactElement => {
  const update = useUpdateJob();
  return (
    <div className="flex flex-wrap items-start gap-x-3 gap-y-2 border-b border-line-solid px-5 pt-4 pb-3 max-[760px]:px-4">
      <div className="grid min-w-0 flex-1 gap-1 max-[760px]:contents">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 max-[760px]:contents">
          <h2 className="m-0 text-title font-semibold tracking-[-0.015em] [overflow-wrap:anywhere] max-[760px]:basis-full">
            {job.name}
          </h2>
          <div className="w-fit max-[760px]:mr-auto">
            <Switch
              checked={job.enabled}
              waiting={update.isPending}
              label={job.enabled ? 'On' : 'Off'}
              {...(job.enabled ? {} : { description: 'No runs are planned. Run now still works.' })}
              onCheckedChange={(enabled) => update.mutate({ id: job.id, fields: { enabled } })}
            />
          </div>
        </div>
        {update.isError ? (
          <p role="alert" className="m-0 text-label text-crit max-[760px]:basis-full">
            <span aria-hidden="true">✕ </span>Not changed: {describeFailure(update.error).message}
          </p>
        ) : null}
      </div>
      <RunNow job={job} active={active} now={now} />
    </div>
  );
};
