import type { LessonView } from '@shared/validation/Lesson';
import type { ReactElement, ReactNode } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { cx } from '@/lib/cx';

import { archivedReason, lessonWriter, targetLabel } from '../logic/words';
import { useLessonsActions } from './lessonsContext';
import { RejectReason } from './RejectReason';
import { Spin } from './Spin';
import { LessonStatusChip } from './StatePill';

const rowButton = 'min-h-7 max-sm:min-h-10';

const Field = ({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}): ReactElement => (
  <>
    <dt className="text-faint group-data-[selected=true]:text-dim">{label}</dt>
    <dd className="m-0 line-clamp-2 max-w-[72ch] text-prose group-data-[more=true]:line-clamp-none">
      {children}
    </dd>
  </>
);

const DecidedLine = ({
  lesson,
  projectName,
}: {
  readonly lesson: LessonView;
  readonly projectName: string | null;
}): ReactElement | null => {
  const lineClass = 'm-0 mt-1 text-label text-dim [&_b]:font-medium [&_b]:text-fg';
  if (lesson.cardTaskId !== null) {
    const title = lesson.class.length > 80 ? `${lesson.class.slice(0, 80)}…` : lesson.class;
    return (
      <p className={lineClass}>
        Card <b className="font-mono">#{lesson.cardTaskId}</b> filed
        {projectName === null ? null : (
          <>
            {' '}
            in <b>{projectName}</b>
          </>
        )}
        , titled “{title}”.
      </p>
    );
  }
  if (lesson.status === 'archived' && lesson.statusReason !== null) {
    return (
      <p className={lineClass}>
        {lesson.reopensTo === null
          ? archivedReason(lesson.statusReason)
          : `Rejected by you: “${lesson.statusReason}”`}
      </p>
    );
  }
  return null;
};

export const LessonRow = ({ lesson }: { readonly lesson: LessonView }): ReactElement => {
  const actions = useLessonsActions();
  const [more, setMore] = useState(false);
  const selected = actions.selected.has(lesson.id);
  const busy = actions.making.has(lesson.id);
  const cardProject =
    lesson.cardProjectId === null ? null : actions.projectName(lesson.cardProjectId);
  const reopenable = lesson.status === 'archived' && lesson.reopensTo !== null;
  return (
    <div
      id={`lesson-${lesson.id}`}
      data-selected={selected}
      data-more={more}
      className={cx(
        'group grid max-w-[980px] min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] gap-x-2.5 gap-y-1 rounded-control border p-2.5 @max-[560px]:grid-cols-[auto_minmax(0,1fr)]',
        selected ? 'border-acc bg-acc-wash' : 'border-line-strong bg-surface-2',
        !lesson.toDecide && 'border-dashed bg-transparent',
        busy && 'opacity-55',
      )}
    >
      <span className="inline-grid size-6 flex-none place-items-center max-sm:size-11">
        {lesson.toDecide ? (
          <Checkbox
            checked={selected}
            aria-label={`Select lesson #${lesson.id}`}
            className="max-sm:before:-inset-4"
            onCheckedChange={(on) => actions.selectLessons([lesson.id], on)}
          />
        ) : null}
      </span>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-small leading-normal text-dim">
          <span className="font-mono text-micro leading-normal font-medium tabular-nums">
            lesson #{lesson.id}
          </span>
          <span>{targetLabel(lesson.changeTargetKind)}</span>
          <LessonStatusChip lesson={lesson} projectName={cardProject} />
        </div>
        <h5 className="m-0 mt-0.5 max-w-[72ch] text-ui leading-[1.45] font-semibold text-fg">
          {lesson.class}
        </h5>
        <dl className="m-0 mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 gap-y-[3px] text-label leading-normal">
          <Field label="Change">{lesson.changeTarget}</Field>
          <Field label="Done when">{lesson.endState}</Field>
          {more ? (
            <>
              <Field label="Applies when">{lesson.appliesWhen}</Field>
              {lesson.cost === null ? null : <Field label="Cost">{lesson.cost}</Field>}
              <Field label="Written by">{lessonWriter(lesson, actions.agents)}</Field>
              {lesson.toDecide && lesson.statusReason !== null ? (
                <Field label="Note">{lesson.statusReason}</Field>
              ) : null}
            </>
          ) : null}
        </dl>
        <DecidedLine lesson={lesson} projectName={cardProject} />
        <button
          type="button"
          aria-expanded={more}
          className="min-h-6 cursor-pointer justify-self-start border-0 bg-transparent p-0 text-label leading-normal text-acc max-sm:min-h-8"
          onClick={() => setMore(!more)}
        >
          {more ? 'Less' : 'More'}
          <span className="sr-only"> about lesson #{lesson.id}</span>
        </button>
      </div>
      <div className="flex flex-col items-stretch gap-1.5 @max-[560px]:col-span-full @max-[560px]:flex-row @max-[560px]:justify-end">
        {lesson.toDecide ? (
          <>
            <Button
              size="sm"
              variant="danger"
              className={rowButton}
              disabled={busy}
              onClick={() => actions.openReject(lesson.id)}
            >
              Reject…<span className="sr-only"> lesson #{lesson.id}</span>
            </Button>
            <Button
              size="sm"
              variant="secondary"
              className={rowButton}
              disabled={busy}
              onClick={() => actions.makeCards([lesson])}
            >
              {busy ? <Spin /> : null}
              {busy ? 'Making…' : 'Make card'}
              <span className="sr-only"> from lesson #{lesson.id}</span>
            </Button>
          </>
        ) : null}
        {reopenable ? (
          <Button
            size="sm"
            variant="ghost"
            className={rowButton}
            onClick={() => actions.reopenLesson(lesson)}
          >
            Reopen<span className="sr-only"> lesson #{lesson.id}</span>
          </Button>
        ) : null}
      </div>
      {actions.rejecting === lesson.id ? (
        <div className="col-span-full mt-1.5 border-t border-line pt-2.5">
          <RejectReason
            question={`Why reject lesson #${lesson.id}? Kept on the lesson.`}
            confirmLabel="Reject lesson"
            onCancel={actions.closeReject}
            onConfirm={(reason) => actions.rejectLessons([lesson], reason)}
          />
        </div>
      ) : null}
    </div>
  );
};
