import type { ScheduledJobView } from '@shared/validation/Scheduler';
import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Icon } from '@/components/ui/Icon';
import { Panel, Regions } from '@/components/ui/Panel';
import { useNow } from '@/lib/clock';
import { cx } from '@/lib/cx';
import { useMediaQuery } from '@/lib/useMediaQuery';
import { useJobs } from '../api/queries';
import { JobEditor } from './JobEditor';
import { JobList } from './JobList';
import { LoadFailure, LoadingSkeleton } from './LoadStates';

/** What the Jobs tab has open: a job, a new job, or nothing (a phone then shows the list). */
export type JobSelection = number | 'new' | null;

const phoneQuery = '(max-width: 760px)';

/** The right-hand pane: the editor of the open job or of a new one, or why there is none. */
const EditorPane = ({
  effective,
  job,
  onSelect,
}: {
  readonly effective: JobSelection;
  readonly job: ScheduledJobView | undefined;
  readonly onSelect: (selection: JobSelection) => void;
}): ReactElement => {
  if (effective === 'new') {
    return (
      <JobEditor
        key="new"
        job={null}
        onBack={() => onSelect(null)}
        onCreated={(created) => onSelect(created.id)}
        onDeleted={() => onSelect(null)}
      />
    );
  }
  if (job === undefined) {
    return (
      <EmptyState
        className="m-auto"
        title={effective === null ? 'Pick a job' : 'This job is not here'}
        description={
          effective === null
            ? 'Its settings, schedule and last runs open here.'
            : 'It was deleted, or it is not yours.'
        }
      />
    );
  }
  return (
    <JobEditor
      key={job.id}
      job={job}
      onBack={() => onSelect(null)}
      onCreated={(created) => onSelect(created.id)}
      onDeleted={() => onSelect(null)}
    />
  );
};

/**
 * The Jobs tab (docs/mockups frames 8 and 12): the job list on the left and the selected job's
 * settings on the right, the Library's list-and-editor layout. At phone width the list and the
 * editor take turns, with "‹ Jobs" back. On a wide screen the first job opens by itself.
 */
export const JobsView = ({
  selection,
  onSelect,
}: {
  readonly selection: JobSelection;
  readonly onSelect: (selection: JobSelection) => void;
}): ReactElement => {
  const jobs = useJobs();
  const now = new Date(useNow());
  const phone = useMediaQuery(phoneQuery);

  if (jobs.isPending) {
    return <LoadingSkeleton what="jobs" />;
  }
  if (jobs.isError) {
    return <LoadFailure what="jobs" error={jobs.error} onRetry={() => void jobs.refetch()} />;
  }
  const list = jobs.data;
  if (list.length === 0 && selection !== 'new') {
    return (
      <EmptyState
        className="m-auto"
        title="No jobs yet"
        description="A job runs an agent on a brief, on a schedule you pick. Its report lands in your Inbox."
        action={
          <Button onClick={() => onSelect('new')}>
            <Icon name="plus" size={14} />
            New job
          </Button>
        }
      />
    );
  }
  const effective = selection ?? (phone ? null : (list[0]?.id ?? null));
  const job = typeof effective === 'number' ? list.find((one) => one.id === effective) : undefined;
  const editing = effective !== null;
  return (
    <Regions columns="300px minmax(0,1fr)" className="max-[760px]:grid-cols-[minmax(0,1fr)]">
      <Panel tone="rail" aria-label="Jobs list" className={cx(editing && 'max-[760px]:hidden')}>
        <JobList
          jobs={list}
          selectedId={typeof effective === 'number' ? effective : null}
          now={now}
          onSelect={onSelect}
        />
      </Panel>
      <Panel aria-label="Selected job" className={cx(!editing && 'max-[760px]:hidden')}>
        <EditorPane effective={effective} job={job} onSelect={onSelect} />
      </Panel>
    </Regions>
  );
};
