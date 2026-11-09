import type { LessonStatus, LessonView } from '@shared/validation/Lesson';
import type { ReactElement } from 'react';

import { FilterChip } from '@/components/ui/FilterChip';

import { targetWord } from '../../inbox/logic/lessons';
import { shortDate } from '../../plan/logic/labels';
import { groupByTarget, statusCounts } from '../logic/review';
import { GroupHead, LessonPill, PlanNumber, SentChip } from './Atoms';

/*
 * Every lesson across plans (docs/mockups/lessons-page.html `.all`), filtered by status and grouped
 * by what each one changes. A lesson sent to an agent carries a Sent chip. A row opens its plan's
 * review.
 */

// the order the mockup's filter row lists them: waiting on a lead, then on the owner, then finished
const statusOrder: ReadonlyArray<LessonStatus> = [
  'pending',
  'parked',
  'approved',
  'applied',
  'archived',
];

const capitalised = (word: string): string => `${word.charAt(0).toUpperCase()}${word.slice(1)}`;

interface AllLessonsProps {
  readonly lessons: ReadonlyArray<LessonView>;
  readonly status: LessonStatus | 'all';
  readonly onStatus: (status: LessonStatus | 'all') => void;
  readonly planTitle: (id: number) => string;
  readonly onOpen: (planId: number) => void;
}

export const AllLessons = ({
  lessons,
  status,
  onStatus,
  planTitle,
  onOpen,
}: AllLessonsProps): ReactElement => {
  const counts = statusCounts(lessons);
  const groups = groupByTarget(lessons, status);
  return (
    <section
      aria-label="All lessons"
      className="grid min-h-0 flex-1 content-start gap-4 overflow-auto bg-bg px-6 pt-[18px] pb-12 max-[720px]:px-3.5 max-[720px]:pt-3.5 max-[720px]:pb-10"
    >
      <div role="group" aria-label="Status" className="flex flex-wrap items-center gap-1.5">
        <FilterChip
          framed
          pressed={status === 'all'}
          onPressedChange={() => onStatus('all')}
          count={counts.all}
        >
          All
        </FilterChip>
        {statusOrder.map((one) => (
          <FilterChip
            key={one}
            framed
            pressed={status === one}
            onPressedChange={() => onStatus(status === one ? 'all' : one)}
            count={counts[one]}
          >
            <LessonPill status={one} />
          </FilterChip>
        ))}
      </div>
      <p className="m-0 text-label text-dim">Grouped by what each lesson changes.</p>
      <div>
        {groups.length === 0 ? (
          <p className="m-0 text-ui text-faint">No lessons in this status.</p>
        ) : null}
        {groups.map((group) => (
          <div key={group.kind} role="group" aria-label={capitalised(targetWord(group.kind))}>
            <GroupHead count={group.lessons.length} className="border-b border-line pt-3.5 pb-1.5">
              {capitalised(targetWord(group.kind))}
            </GroupHead>
            {group.lessons.map((lesson) => (
              <button
                key={lesson.id}
                type="button"
                aria-label={lesson.class}
                onClick={() => onOpen(lesson.fromPlanId)}
                className="grid w-full cursor-pointer grid-cols-[86px_minmax(0,1.3fr)_minmax(0,1fr)_200px] items-center gap-3.5 border-0 border-b border-line bg-transparent px-1.5 py-2.5 text-left text-ui hover:bg-surface-2 max-[720px]:grid-cols-[minmax(0,1fr)_auto] max-[720px]:gap-x-2.5 max-[720px]:gap-y-1 max-[720px]:px-1 max-[720px]:py-3"
              >
                <span className="max-[720px]:col-start-2 max-[720px]:row-start-1">
                  <LessonPill status={lesson.status} />
                </span>
                <span className="leading-[1.35] font-medium text-fg max-[720px]:col-start-1 max-[720px]:row-start-1">
                  {lesson.class}
                  {lesson.dispatchedAt === null ? null : <SentChip className="ml-2 align-[1px]" />}
                </span>
                <span className="min-w-0 text-label leading-[1.4] text-dim max-[720px]:col-span-full">
                  {lesson.changeTarget}
                  {lesson.status === 'archived' && lesson.statusReason !== null
                    ? ` Archived: "${lesson.statusReason}"`
                    : null}
                </span>
                {/* a long plan title gives way; the plan's number and the date always show */}
                <span className="flex min-w-0 justify-end gap-1 text-small leading-[1.4] whitespace-nowrap text-dim max-[720px]:col-span-full max-[720px]:justify-start">
                  <PlanNumber id={lesson.fromPlanId} />
                  <span className="min-w-0 overflow-hidden text-ellipsis">
                    {planTitle(lesson.fromPlanId)}
                  </span>
                  <span>· {shortDate(lesson.createdAt)}</span>
                </span>
              </button>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
};
