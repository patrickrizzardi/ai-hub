import type { LessonView } from '@shared/validation/Lesson';
import type { ReactElement } from 'react';

import { FilterChip } from '@/components/ui/FilterChip';

import { archivedReason, targetWord } from '../logic/words';
import { shortDate } from '../../plan/logic/labels';
import type { LessonFilter } from '../logic/review';
import { filterCounts, groupByTarget, lessonStateOf, lessonStates } from '../logic/review';
import { GroupHead, LessonPill, PlanNumber } from './Atoms';

/*
 * Every lesson across plans (docs/mockups/lessons-page.html `.all`), filtered and grouped by what
 * each one changes. The filter row opens on Needs you, the lessons the owner has to decide or send,
 * then All, then one chip per pill word. A row opens its plan's review.
 */

const capitalised = (word: string): string => `${word.charAt(0).toUpperCase()}${word.slice(1)}`;

// on a phone the chips are taller, as the mockup draws them
const chipPhone = 'max-[720px]:px-3 max-[720px]:py-3';

interface AllLessonsProps {
  readonly lessons: ReadonlyArray<LessonView>;
  readonly filter: LessonFilter;
  readonly onFilter: (filter: LessonFilter) => void;
  readonly planTitle: (id: number) => string;
  readonly onOpen: (planId: number) => void;
}

export const AllLessons = ({
  lessons,
  filter,
  onFilter,
  planTitle,
  onOpen,
}: AllLessonsProps): ReactElement => {
  const counts = filterCounts(lessons);
  const groups = groupByTarget(lessons, filter);
  return (
    <section
      aria-label="All lessons"
      className="grid min-h-0 flex-1 content-start gap-4 overflow-auto bg-bg px-6 pt-[18px] pb-12 max-[720px]:px-3.5 max-[720px]:pt-3.5 max-[720px]:pb-10"
    >
      <div role="group" aria-label="Filter" className="flex flex-wrap items-center gap-1.5">
        <FilterChip
          className={chipPhone}
          framed
          pressed={filter === 'needs'}
          onPressedChange={() => onFilter(filter === 'needs' ? 'all' : 'needs')}
          count={counts.needs}
        >
          Needs you
        </FilterChip>
        <FilterChip
          className={chipPhone}
          framed
          pressed={filter === 'all'}
          onPressedChange={() => onFilter('all')}
          count={counts.all}
        >
          All
        </FilterChip>
        {lessonStates.map((one) => (
          <FilterChip
            className={chipPhone}
            key={one}
            framed
            pressed={filter === one}
            onPressedChange={() => onFilter(filter === one ? 'all' : one)}
            count={counts[one]}
          >
            <LessonPill state={one} />
          </FilterChip>
        ))}
      </div>
      <p className="m-0 text-label text-dim">Grouped by what each lesson changes.</p>
      <div>
        {groups.length === 0 ? (
          <p className="m-0 text-ui text-faint">No lessons match this filter.</p>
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
                className="grid w-full cursor-pointer grid-cols-[176px_minmax(0,1.3fr)_minmax(0,1fr)_200px] items-center gap-3.5 border-0 border-b border-line bg-transparent px-1.5 py-2.5 text-left text-ui hover:bg-surface-2 max-[720px]:grid-cols-[minmax(0,1fr)_auto] max-[720px]:gap-x-2.5 max-[720px]:gap-y-1 max-[720px]:px-1 max-[720px]:py-3"
              >
                <span className="max-[720px]:col-start-2 max-[720px]:row-start-1">
                  <LessonPill state={lessonStateOf(lesson)} />
                </span>
                <span className="leading-[1.35] font-medium text-fg max-[720px]:col-start-1 max-[720px]:row-start-1">
                  {lesson.class}
                </span>
                <span className="min-w-0 text-label leading-[1.4] text-dim max-[720px]:col-span-full">
                  {lesson.changeTarget}
                  {lesson.status === 'archived' && lesson.statusReason !== null
                    ? ` ${archivedReason(lesson.statusReason)}`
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
