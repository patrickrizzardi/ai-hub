import type { ScheduledJobView } from '@shared/validation/Scheduler';
import type { ReactElement } from 'react';
import { useState } from 'react';

import { ListBox, ListItem } from '@/components/ui/ListItem';
import { SearchBox } from '@/components/ui/SearchBox';
import { cx } from '@/lib/cx';

import { nextShortWords, onceWords, scheduleWords, shortMoment } from '../logic/words';

/** The on/off state drawn as a switch in a row: the real switch is in the editor, since a listbox row holds nothing to press. */
const SwitchMark = ({ on }: { readonly on: boolean }): ReactElement => (
  <span
    aria-hidden="true"
    className={cx('relative inline-block h-4 w-7 rounded-[9px]', on ? 'bg-acc' : 'bg-hover')}
  >
    <span
      className={cx(
        'absolute top-0.5 size-3 rounded-round',
        on ? 'left-[14px] bg-fg' : 'left-0.5 bg-dim',
      )}
    />
  </span>
);

const rowMeta = (job: ScheduledJobView): string =>
  [
    job.enabled ? null : 'Off',
    scheduleWords(job.schedule, job.timeZone),
    job.agentName,
    job.projectName ?? 'no project',
  ]
    .filter((part) => part !== null)
    .join(' · ');

/** A row's last line: a skipped run's warning, the run going now, the next run, or a finished once job. */
const RowStatus = ({
  job,
  now,
}: {
  readonly job: ScheduledJobView;
  readonly now: Date;
}): ReactElement | null => {
  const line = 'font-sans text-small leading-[1.25]';
  if (job.warning !== null) {
    return (
      <span className={cx(line, 'text-warn')}>
        <span aria-hidden="true">⚠ </span>Skipped {shortMoment(job.warning.dueAt, job.timeZone)}:{' '}
        {job.warning.reason ?? 'the last run was still going'}
      </span>
    );
  }
  if (job.running) {
    return (
      <span className={cx(line, 'text-prose')}>
        <span aria-hidden="true" className="mr-[5px] inline-block size-[7px] rounded-round bg-ok" />
        Running now
      </span>
    );
  }
  if (job.finished && job.schedule.kind === 'once') {
    return (
      <span className={cx(line, 'text-dim')}>Ran {onceWords(job.schedule.at, job.timeZone)}</span>
    );
  }
  if (job.nextRunAt === null) {
    return null;
  }
  return (
    <span className={cx(line, 'text-dim')}>
      Next: {nextShortWords(job.nextRunAt, now, job.timeZone)}
    </span>
  );
};

/** The jobs, with a search box above them; picking one opens its settings. */
export const JobList = ({
  jobs,
  selectedId,
  now,
  onSelect,
}: {
  readonly jobs: ReadonlyArray<ScheduledJobView>;
  readonly selectedId: number | null;
  readonly now: Date;
  readonly onSelect: (id: number) => void;
}): ReactElement => {
  const [search, setSearch] = useState('');
  const needle = search.trim().toLowerCase();
  const shown = jobs.filter(
    (job) =>
      needle === '' ||
      `${job.name} ${job.agentName} ${job.projectName ?? ''}`.toLowerCase().includes(needle),
  );
  return (
    <>
      <div className="flex-none px-3.5 py-2.5">
        <SearchBox
          aria-label="Search jobs"
          placeholder="Search jobs"
          value={search}
          onValueChange={setSearch}
        />
      </div>
      {shown.length === 0 ? (
        <p className="m-0 px-4 py-5 text-ui text-dim">No job matches “{search}”.</p>
      ) : (
        <ListBox aria-label="Jobs" className="gap-px pb-2">
          {shown.map((job) => (
            <ListItem
              key={job.id}
              title={job.name}
              trailing={<SwitchMark on={job.enabled} />}
              meta={rowMeta(job)}
              footer={<RowStatus job={job} now={now} />}
              selected={job.id === selectedId}
              onSelect={() => onSelect(job.id)}
            />
          ))}
        </ListBox>
      )}
    </>
  );
};
