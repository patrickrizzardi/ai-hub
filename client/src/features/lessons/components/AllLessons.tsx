import type { LessonView } from '@shared/validation/Lesson';
import type { ReactElement } from 'react';

import { FilterChip } from '@/components/ui/FilterChip';

import type { Agent } from '../../library/api/types';
import type { LessonFilter } from '../logic/review';
import { filterCounts, groupByTarget, lessonStates } from '../logic/review';
import { targetWord } from '../logic/words';
import { GroupHead, LessonPill, None } from './Atoms';
import { LessonCard } from './LessonCard';
import { CardList, FilterRow, filterChipPhone, TabSection } from './TabLayout';

/*
 * Every lesson across plans, drawn as the Hub suggestions tab draws its list (HubSuggestions.tsx):
 * the filter chips, then a card for each lesson, grouped by what each one changes. The filter row
 * opens on Needs you, the lessons the owner has to decide or send, then All, then one chip per pill
 * word. Each card carries its own buttons, and names the plan whose review it opens.
 */

const capitalised = (word: string): string => `${word.charAt(0).toUpperCase()}${word.slice(1)}`;

interface AllLessonsProps {
  readonly lessons: ReadonlyArray<LessonView>;
  readonly agents: ReadonlyArray<Agent> | undefined;
  readonly filter: LessonFilter;
  readonly onFilter: (filter: LessonFilter) => void;
  readonly planTitle: (id: number) => string;
  readonly onOpen: (planId: number) => void;
}

export const AllLessons = ({
  lessons,
  agents,
  filter,
  onFilter,
  planTitle,
  onOpen,
}: AllLessonsProps): ReactElement => {
  const counts = filterCounts(lessons);
  const groups = groupByTarget(lessons, filter);
  return (
    <TabSection label="All lessons">
      <FilterRow>
        <FilterChip
          className={filterChipPhone}
          framed
          pressed={filter === 'needs'}
          onPressedChange={() => onFilter(filter === 'needs' ? 'all' : 'needs')}
          count={counts.needs}
        >
          Needs you
        </FilterChip>
        <FilterChip
          className={filterChipPhone}
          framed
          pressed={filter === 'all'}
          onPressedChange={() => onFilter('all')}
          count={counts.all}
        >
          All
        </FilterChip>
        {lessonStates.map((one) => (
          <FilterChip
            className={filterChipPhone}
            key={one}
            framed
            pressed={filter === one}
            onPressedChange={() => onFilter(filter === one ? 'all' : one)}
            count={counts[one]}
          >
            <LessonPill state={one} />
          </FilterChip>
        ))}
      </FilterRow>
      <p className="m-0 text-label text-dim">Grouped by what each lesson changes.</p>
      {groups.length === 0 ? <None>No lessons match this filter.</None> : null}
      {groups.map((group) => (
        <div
          key={group.kind}
          role="group"
          aria-label={capitalised(targetWord(group.kind))}
          className="grid gap-2.5"
        >
          <GroupHead count={group.lessons.length}>{capitalised(targetWord(group.kind))}</GroupHead>
          <CardList>
            {group.lessons.map((lesson) => (
              <LessonCard
                key={lesson.id}
                lesson={lesson}
                agents={agents}
                planTitle={planTitle}
                onOpenPlan={onOpen}
              />
            ))}
          </CardList>
        </div>
      ))}
    </TabSection>
  );
};
