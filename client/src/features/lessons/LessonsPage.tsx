import type { HubSuggestionStatus } from '@shared/validation/HubSuggestion';
import type { ReactElement } from 'react';
import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router';

import type { SelectOption } from '@/components/ui/Select';
import { Select } from '@/components/ui/Select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/Tabs';
import { cx } from '@/lib/cx';

import { useProjects } from '../library/api/queries';
import { useAllLessons, usePlanReviews } from './api/queries';
import { useSuggestions } from './api/suggestionQueries';
import { useSuggestionsSocket } from './api/useSuggestionsSocket';
import { HubSuggestions } from './components/HubSuggestions';
import type { SetParams } from './components/LessonsTab';
import { LessonsTab } from './components/LessonsTab';
import type { ProjectFilter } from './logic/review';
import { lessonsInProject, needsYouCounts } from './logic/review';
import { filterOf, suggestionCounts } from './logic/suggestions';

/*
 * The Lessons page: two tabs, Lessons (components/LessonsTab.tsx) and Hub suggestions
 * (components/HubSuggestions.tsx). What is shown lives in the address (?tab=suggestions&filter=filed
 * beside the Lessons tab's own ?view, ?plan, ?project and ?status), so a link or a reload opens it.
 * The tabs, the view switch and the project picker share one bar; the Hub suggestions tab shows
 * only the tabs.
 */

const projectFilterOf = (word: string | null): ProjectFilter => {
  const id = Number(word);
  return word !== null && Number.isSafeInteger(id) && id > 0 ? id : 'all';
};

interface ControlsProps {
  readonly view: 'plan' | 'all';
  /** Nothing to show: the view switch is left out. */
  readonly nothing: boolean;
  readonly project: ProjectFilter;
  readonly projectOptions: ReadonlyArray<SelectOption>;
  readonly set: SetParams;
}

const segment = (on: boolean): string =>
  cx(
    'cursor-pointer border-0 px-3 py-[5px] text-ui leading-none max-[720px]:py-2.5',
    on ? 'bg-surface-2 font-medium text-fg' : 'bg-transparent text-dim hover:text-fg',
  );

/**
 * The view switch (By plan, All lessons) and the project picker: the right of the tab row on a
 * wide screen, a row of their own under the tabs on a phone.
 */
const Controls = ({ view, nothing, project, projectOptions, set }: ControlsProps): ReactElement => (
  <div className="flex items-center gap-2.5 border-b border-line bg-region px-5 max-[720px]:border-b-0 max-[720px]:bg-transparent max-[720px]:px-4 max-[720px]:pt-3 max-[720px]:pb-1">
    {nothing ? null : (
      <div
        role="group"
        aria-label="View"
        className="inline-flex flex-none overflow-hidden rounded-control ring-1 ring-line-strong ring-inset"
      >
        <button
          type="button"
          aria-pressed={view === 'plan'}
          className={segment(view === 'plan')}
          onClick={() => set({ view: null, status: null })}
        >
          By plan
        </button>
        <button
          type="button"
          aria-pressed={view === 'all'}
          className={cx(segment(view === 'all'), 'border-l border-line-strong')}
          onClick={() => set({ view: 'all', plan: null })}
        >
          All<span className="max-[720px]:hidden"> lessons</span>
        </button>
      </div>
    )}
    <Select
      look="compact"
      lead="Project"
      aria-label="Project"
      className="max-[720px]:flex-1 max-[720px]:py-2.5 max-[720px]:[&>span:last-child]:ml-auto"
      options={projectOptions}
      value={project === 'all' ? 'all' : String(project)}
      onValueChange={(value) => set({ project: value === 'all' ? null : value, plan: null })}
    />
  </div>
);

const PAGE_TABS = ['lessons', 'suggestions'] as const;

/**
 * The page: the Lessons tab above, and the Hub suggestions tab for what the owner's agents say the
 * hub needs (components/HubSuggestions.tsx). The tab and the suggestions' status live in the address
 * (?tab=suggestions&filter=filed) beside the Lessons tab's own, so a link or a reload opens them.
 * The suggestions are read, and kept live, while the page is open, so the tab's count of open ones
 * follows an agent's new suggestion from either tab. The Lessons tab's count is how many lessons
 * need the owner in the project shown (needsYou in logic/review.ts).
 */
export const LessonsPage = (): ReactElement => {
  const [params, setParams] = useSearchParams();
  useSuggestionsSocket();
  const suggestions = useSuggestions().data;
  const lessonsQuery = useAllLessons();
  const plansQuery = usePlanReviews();
  const projects = useProjects().data;
  const page = PAGE_TABS.find((one) => one === params.get('tab')) ?? 'lessons';
  const open = suggestions === undefined ? undefined : suggestionCounts(suggestions).open;

  const project = projectFilterOf(params.get('project'));
  const plans = useMemo(() => plansQuery.data ?? [], [plansQuery.data]);
  const lessons = useMemo(() => lessonsQuery.data ?? [], [lessonsQuery.data]);
  const shownLessons = useMemo(
    () => lessonsInProject(lessons, plans, project),
    [lessons, plans, project],
  );
  const loading = lessonsQuery.data === undefined || plansQuery.data === undefined;
  const nothing = !loading && plans.length === 0 && lessons.length === 0;
  const needs = loading ? 0 : needsYouCounts(shownLessons).total;

  const set = useCallback<SetParams>(
    (changes) => {
      setParams((current) => {
        const next = new URLSearchParams(current);
        for (const [key, value] of Object.entries(changes)) {
          if (value === null) {
            next.delete(key);
          } else {
            next.set(key, value);
          }
        }
        return next;
      });
    },
    [setParams],
  );

  const setTab = (next: string): void => {
    set({ tab: next === 'suggestions' ? next : null });
  };
  const setFilter = (status: HubSuggestionStatus): void => {
    set({ filter: status === 'open' ? null : status });
  };

  return (
    <Tabs value={page} onValueChange={setTab} className="flex h-full min-h-0 flex-col">
      <div className="grid flex-none grid-cols-[minmax(0,1fr)_auto] max-[720px]:grid-cols-1">
        <TabsList aria-label="Lessons page" className="min-h-[46px] bg-region">
          <TabsTrigger value="lessons" {...(needs > 0 ? { count: needs, staged: true } : {})}>
            Lessons
          </TabsTrigger>
          <TabsTrigger
            value="suggestions"
            {...(open === undefined ? {} : { count: open, staged: page === 'suggestions' })}
          >
            Hub suggestions
          </TabsTrigger>
        </TabsList>
        {page === 'lessons' ? (
          <Controls
            view={params.get('view') === 'all' ? 'all' : 'plan'}
            nothing={nothing}
            project={project}
            projectOptions={[
              { value: 'all', label: 'All' },
              ...(projects ?? []).map((one) => ({ value: String(one.id), label: one.name })),
            ]}
            set={set}
          />
        ) : null}
      </div>
      <TabsContent value="lessons" className="flex min-h-0 flex-1 flex-col">
        <LessonsTab
          lessons={lessons}
          plans={plans}
          shownLessons={shownLessons}
          project={project}
          loading={loading}
          failure={lessonsQuery.error ?? plansQuery.error}
          set={set}
        />
      </TabsContent>
      <TabsContent value="suggestions" className="flex min-h-0 flex-1 flex-col">
        <HubSuggestions status={filterOf(params.get('filter'))} onStatus={setFilter} />
      </TabsContent>
    </Tabs>
  );
};
