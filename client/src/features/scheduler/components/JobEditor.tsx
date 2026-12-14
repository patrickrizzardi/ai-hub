import type { ScheduledJobView } from '@shared/validation/Scheduler';
import type { ReactElement } from 'react';
import { useRef, useState } from 'react';

import { Banner } from '@/components/ui/Banner';
import { Icon } from '@/components/ui/Icon';
import { useNow } from '@/lib/clock';
import { useMediaQuery } from '@/lib/useMediaQuery';
import { browserTimeZone } from '../../usage/api/queries';
import { useJobRuns } from '../api/queries';
import { onceWords } from '../logic/words';
import { DeleteJobDialog } from './DeleteJobDialog';
import { JobFields } from './JobFields';
import { JobFooter } from './JobFooter';
import { activeRunOf, JobHeader } from './JobHeader';
import { LAST_RUNS, LastRuns } from './LastRuns';
import { NextRunLine } from './NextRunLine';
import { RepeatsPicker } from './RepeatsPicker';
import { SkipWarning } from './SkipWarning';
import { useJobForm } from './useJobForm';

const phoneQuery = '(max-width: 760px)';

interface JobEditorProps {
  /** The saved job, or null for a new one. The parent keys the editor by job, so a draft is never carried over. */
  readonly job: ScheduledJobView | null;
  /** A phone's "‹ Jobs": the list and the editor take turns. */
  readonly onBack: () => void;
  /** A new job was created. */
  readonly onCreated: (job: ScheduledJobView) => void;
  /** The job was deleted. */
  readonly onDeleted: () => void;
}

/** A finished once job says when it ran, and how to run it again. */
const finishedNote = (job: ScheduledJobView | null, edited: boolean): string | null =>
  job !== null && job.finished && job.schedule.kind === 'once' && !edited
    ? `Ran ${onceWords(job.schedule.at, job.timeZone)}. Pick a new time to run it again.`
    : null;

/**
 * The job's settings (docs/mockups frames 8, 9 and 12). The form edits its own draft (useJobForm):
 * a push that moves the job's next run never touches what is typed. Name, agent, project, brief and
 * schedule are saved together by Save changes; the on/off switch and Run now act at once
 * (JobHeader). A refused save keeps the fields.
 */
export const JobEditor = ({ job, onBack, onCreated, onDeleted }: JobEditorProps): ReactElement => {
  const now = new Date(useNow());
  const phone = useMediaQuery(phoneQuery);
  const timeZone = browserTimeZone();
  const form = useJobForm(job, now, timeZone, onCreated);
  const runs = useJobRuns(job?.id ?? 0, LAST_RUNS, job !== null);
  const [deleting, setDeleting] = useState(false);
  const nameField = useRef<HTMLInputElement>(null);
  const note = finishedNote(job, form.changes.length > 0);

  return (
    <>
      <button
        type="button"
        onClick={onBack}
        className="mx-2 mt-2 hidden items-center gap-1 justify-self-start rounded-control border-0 bg-transparent py-2 pr-2.5 pl-1.5 text-ui leading-none font-medium text-dim hover:bg-surface-2 hover:text-fg max-[760px]:inline-flex max-[760px]:min-h-11"
      >
        <Icon name="chevron" size={16} className="rotate-180" />
        Jobs
      </button>
      {job === null ? (
        <div className="border-b border-line-solid px-5 pt-4 pb-3 max-[760px]:px-4">
          <h2 className="m-0 text-title font-semibold tracking-[-0.015em]">New job</h2>
        </div>
      ) : (
        <JobHeader job={job} active={activeRunOf(runs.data)} now={now} />
      )}
      <div className="grid min-h-0 flex-1 content-start gap-[18px] overflow-auto px-5 pt-[18px] pb-6 max-[760px]:px-4">
        {job === null || job.warning === null ? null : (
          <SkipWarning warning={job.warning} timeZone={job.timeZone} now={now} />
        )}
        <div className="grid max-w-[780px] gap-[18px]">
          <JobFields
            draft={form.draft}
            onChange={form.edit}
            nameRef={nameField}
            focusName={job === null}
          />
          <RepeatsPicker
            draft={form.draft.schedule}
            onChange={(schedule) => form.edit({ schedule })}
            problem={form.problem}
            phone={phone}
          />
          <NextRunLine
            schedule={form.schedule}
            timeZone={timeZone}
            now={now}
            advanced={form.draft.schedule.advanced}
          />
          {note === null ? null : <p className="m-0 text-label text-dim">{note}</p>}
          {job === null ? null : <LastRuns jobId={job.id} timeZone={job.timeZone} />}
        </div>
      </div>
      {form.refusal === null ? null : (
        <div className="px-5 pb-3 max-[760px]:px-4">
          <Banner tone="warn" role="alert">
            <b>Not saved.</b> {form.refusal}
          </Banner>
        </div>
      )}
      <JobFooter
        form={form}
        isNew={job === null}
        onDelete={() => setDeleting(true)}
        onCancel={onBack}
        onDiscard={() => {
          form.discard();
          // Discard leaves with the footer's buttons: focus goes back to the form, not to the page
          nameField.current?.focus();
        }}
      />
      {job === null ? null : (
        <DeleteJobDialog
          job={job}
          open={deleting}
          onOpenChange={setDeleting}
          onDeleted={onDeleted}
        />
      )}
    </>
  );
};
