import type { HubSuggestionStatus } from '@shared/validation/HubSuggestion';
import type { LessonView } from '@shared/validation/Lesson';
import type { PlanReviewRow } from '@shared/validation/PlanReview';
import type { ReactElement } from 'react';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router';

import { Icon } from '@/components/ui/Icon';
import { InlineNotice } from '@/components/ui/InlineNotice';
import type { SelectOption } from '@/components/ui/Select';
import { Select } from '@/components/ui/Select';
import { Spinner } from '@/components/ui/Spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/Tabs';
import { cx } from '@/lib/cx';
import { describeFailure } from '@/lib/failure';

import { useAgents, useProjects } from '../library/api/queries';
import type { Agent } from '../library/api/types';
import { useAllLessons, usePlanReviews } from './api/queries';
import { useSuggestions } from './api/suggestionQueries';
import { useSuggestionsSocket } from './api/useSuggestionsSocket';
import { AllLessons } from './components/AllLessons';
import { HubSuggestions } from './components/HubSuggestions';
import { PlanList } from './components/PlanList';
import { PlanReview } from './components/PlanReview';
import type { LessonFilter, PlanGroups, ProjectFilter } from './logic/review';
import {
  filterOfWord,
  groupPlans,
  lessonsByPlan,
  lessonsInProject,
  listedPlans,
  needsYouCounts,
} from './logic/review';
import { filterOf, suggestionCounts } from './logic/suggestions';

/*
 * The Lessons tab (docs/mockups/lessons-page-redesign.html), the first of the page's two tabs (the
 * second is Hub suggestions, below): the after action reviews of plans across every project,
 * beside the Inbox. By plan lists the plans by where their review stands and opens one plan's
 * answers and lessons; All lessons lists every lesson by what it changes, and the phone's strip
 * opens it on Needs you. What is shown lives in the address (?view=all, ?plan=212,
 * ?project=3, ?status=needs), so a link or a reload opens it. On a phone the plan list and the
 * picked plan take turns, as in the Inbox. The tabs, the view switch and the project picker share
 * one bar; the Hub suggestions tab shows only the tabs.
 */

const projectFilterOf = (word: string | null): ProjectFilter => {
  const id = Number(word);
  return word !== null && Number.isSafeInteger(id) && id > 0 ? id : 'all';
};

const NoPlans = (): ReactElement => (
  <div className="grid flex-1 place-items-center bg-bg p-6">
    <div className="grid max-w-[420px] justify-items-center gap-2 text-center">
      <span className="mb-1 grid size-9 place-items-center rounded-round bg-surface-2 text-dim">
        <Icon name="lessons" size={17} strokeWidth={1.8} />
      </span>
      <h2 className="m-0 text-heading font-semibold text-fg">No finished plans yet</h2>
      <p className="m-0 text-[13.5px] leading-[1.55] text-dim">
        When a plan&apos;s last card is done or cancelled, the hub asks the plan&apos;s leader what
        went right, or what went wrong and why. The review and its lessons show here.
      </p>
    </div>
  </div>
);

type SetParams = (changes: Record<string, string | null>) => void;

interface ByPlanProps {
  readonly groups: PlanGroups;
  readonly plans: ReadonlyArray<PlanReviewRow>;
  readonly lessons: ReadonlyArray<LessonView>;
  readonly pickedId: number | null;
  readonly agents: ReadonlyArray<Agent> | undefined;
  readonly projectName: (projectId: number) => string;
  /** The one project the plans are filtered to; null when every project is shown. */
  readonly project: string | null;
  /** How many of the lessons in the project shown need the owner. */
  readonly needs: { readonly decide: number; readonly ready: number };
  /** Where the phone's strip leads: the Needs you filter of All lessons. */
  readonly needsTo: string;
  readonly planTitle: (id: number) => string;
  readonly set: SetParams;
}

/** The plan list beside the picked plan's review; on a phone they take turns. */
const ByPlan = ({
  groups,
  plans,
  lessons,
  pickedId,
  agents,
  projectName,
  project,
  needs,
  needsTo,
  planTitle,
  set,
}: ByPlanProps): ReactElement => {
  const byPlan = lessonsByPlan(lessons);
  const detail = useRef<HTMLDivElement>(null);
  // a picked plan opens wherever it came from (a row of All lessons can name an unfinished plan);
  // with none picked, a wide screen shows the first in the list
  const picked =
    plans.find((plan) => plan.id === pickedId) ??
    (pickedId === null ? listedPlans(groups)[0] : undefined);
  const turn = pickedId !== null;

  // a phone opening another plan starts at its top
  useEffect(() => {
    detail.current?.scrollTo({ top: 0 });
  }, [picked?.id]);

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[360px_minmax(0,1fr)] bg-bg max-[720px]:block max-[720px]:overflow-auto">
      <PlanList
        groups={groups}
        picked={picked?.id ?? null}
        project={project}
        lessonsOf={(planId) => byPlan.get(planId) ?? { total: 0, needs: 0 }}
        needs={needs}
        needsTo={needsTo}
        onPick={(planId) => set({ plan: String(planId) })}
        {...(turn ? { className: 'max-[720px]:hidden' } : {})}
      />
      <div
        ref={detail}
        className={cx('min-h-0 overflow-auto bg-bg', !turn && 'max-[720px]:hidden')}
      >
        {picked === undefined ? (
          <p className="m-0 px-8 pt-[22px] text-ui text-faint">
            {pickedId === null ? 'Pick a plan to read its review.' : 'This plan is not listed.'}
          </p>
        ) : (
          <PlanReview
            key={picked.id}
            plan={picked}
            projectName={projectName(picked.projectId)}
            // in the order the review recorded them, as the leader wrote them
            lessons={[...lessons.filter((lesson) => lesson.fromPlanId === picked.id)].reverse()}
            agents={agents}
            planTitle={planTitle}
            onBack={() => set({ plan: null })}
          />
        )}
      </div>
    </div>
  );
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

interface LessonsTabProps {
  readonly lessons: ReadonlyArray<LessonView>;
  readonly plans: ReadonlyArray<PlanReviewRow>;
  /** The lessons whose plan is in the project filter. */
  readonly shownLessons: ReadonlyArray<LessonView>;
  readonly project: ProjectFilter;
  readonly loading: boolean;
  readonly failure: Error | null;
  readonly set: SetParams;
}

const LessonsTab = ({
  lessons,
  plans,
  shownLessons,
  project,
  loading,
  failure,
  set,
}: LessonsTabProps): ReactElement | null => {
  const [params] = useSearchParams();
  const projects = useProjects().data;
  const agents = useAgents().data;

  const view = params.get('view') === 'all' ? 'all' : 'plan';
  const pickedWord = params.get('plan');

  const groups = useMemo(() => groupPlans(plans, project, lessons), [plans, project, lessons]);

  const projectName = (projectId: number): string =>
    projects?.find((one) => one.id === projectId)?.name ?? `project ${projectId}`;
  const planTitle = (id: number): string =>
    plans.find((plan) => plan.id === id)?.title ?? `plan ${id}`;

  const nothing = !loading && plans.length === 0 && lessons.length === 0;
  const needsTo = ((): string => {
    const next = new URLSearchParams(params);
    next.set('view', 'all');
    next.set('status', 'needs');
    next.delete('plan');
    return `?${next.toString()}`;
  })();

  if (failure !== null) {
    return (
      <div className="p-6">
        <InlineNotice tone="warn">{describeFailure(failure).message}</InlineNotice>
      </div>
    );
  }
  if (loading) {
    return (
      <div className="grid flex-1 place-items-center">
        <Spinner label="Reading the lessons" />
      </div>
    );
  }
  if (nothing) {
    return <NoPlans />;
  }
  if (view === 'all') {
    return (
      <AllLessons
        lessons={shownLessons}
        filter={filterOfWord(params.get('status'))}
        onFilter={(next: LessonFilter) => set({ status: next === 'all' ? null : next })}
        planTitle={planTitle}
        onOpen={(planId) => set({ view: null, status: null, plan: String(planId) })}
      />
    );
  }
  return (
    <ByPlan
      groups={groups}
      plans={plans}
      lessons={lessons}
      pickedId={pickedWord === null ? null : Number(pickedWord)}
      agents={agents}
      projectName={projectName}
      project={project === 'all' ? null : projectName(project)}
      needs={needsYouCounts(shownLessons)}
      needsTo={needsTo}
      planTitle={planTitle}
      set={set}
    />
  );
};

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
