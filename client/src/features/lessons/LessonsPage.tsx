import type { HubSuggestionStatus } from '@shared/validation/HubSuggestion';
import type { LessonStatus, LessonView } from '@shared/validation/Lesson';
import { lessonStatuses } from '@shared/validation/Lesson';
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
import type { PlanGroups, ProjectFilter } from './logic/review';
import { groupPlans, lessonsInProject, listedPlans } from './logic/review';
import { filterOf, suggestionCounts } from './logic/suggestions';

/*
 * The Lessons tab (docs/mockups/lessons-page.html), the first of the page's two tabs (the second is
 * Hub suggestions, below): the after action reviews of finished plans across every project, beside
 * the Inbox. By plan lists the finished plans by where their review stands and
 * opens one plan's answers and lessons; All lessons lists every lesson by what it changes. What is
 * shown lives in the address (?view=all, ?plan=212, ?project=3, ?status=approved), so a link
 * or a reload opens it. On a phone the plan list and the picked plan take turns, as in the Inbox.
 */

const projectFilterOf = (word: string | null): ProjectFilter => {
  const id = Number(word);
  return word !== null && Number.isSafeInteger(id) && id > 0 ? id : 'all';
};

const statusOf = (word: string | null): LessonStatus | 'all' =>
  lessonStatuses.find((status) => status === word) ?? 'all';

const tab = (on: boolean): string =>
  cx(
    'inline-flex cursor-pointer items-center gap-1.5 rounded-chip border-0 px-[11px] py-1.5 text-label leading-none font-medium whitespace-nowrap',
    on
      ? 'bg-hover text-fg shadow-[inset_0_0_0_1px_var(--color-line-strong)]'
      : 'bg-transparent text-dim hover:text-fg',
  );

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

/** "All projects", or the project's name: what the header says is shown. */
const whereOf = (project: ProjectFilter, projectName: (id: number) => string): string =>
  project === 'all' ? 'All projects' : projectName(project);

interface ByPlanProps {
  readonly groups: PlanGroups;
  readonly plans: ReadonlyArray<PlanReviewRow>;
  readonly lessons: ReadonlyArray<LessonView>;
  readonly pickedId: number | null;
  readonly agents: ReadonlyArray<Agent> | undefined;
  readonly projectName: (projectId: number) => string;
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
  planTitle,
  set,
}: ByPlanProps): ReactElement => {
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
        projectName={projectName}
        lessonCount={(planId) => lessons.filter((lesson) => lesson.fromPlanId === planId).length}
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

interface HeaderProps {
  readonly where: string;
  readonly view: 'plan' | 'all';
  /** Nothing to show: the view switch is left out. */
  readonly nothing: boolean;
  readonly lessonCount: number;
  readonly project: ProjectFilter;
  readonly projectOptions: ReadonlyArray<SelectOption>;
  readonly set: SetParams;
}

/** The bar over the page: which projects, By plan or All lessons, and the project filter. */
const Header = ({
  where,
  view,
  nothing,
  lessonCount,
  project,
  projectOptions,
  set,
}: HeaderProps): ReactElement => (
  <div className="flex flex-none items-center gap-[18px] border-b border-line bg-region px-[18px] py-2.5 max-[720px]:flex-wrap max-[720px]:gap-2.5 max-[720px]:px-3.5">
    <span className="text-ui text-dim max-[720px]:hidden">
      <b className="font-medium text-fg">{where}</b>
    </span>
    {nothing ? null : (
      <div
        role="tablist"
        aria-label="Lessons by"
        className="inline-flex gap-0.5 rounded-control bg-surface p-0.5 shadow-[inset_0_0_0_1px_var(--color-line)]"
      >
        <button
          type="button"
          role="tab"
          aria-selected={view === 'plan'}
          className={tab(view === 'plan')}
          onClick={() => set({ view: null, status: null })}
        >
          By plan
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === 'all'}
          className={tab(view === 'all')}
          onClick={() => set({ view: 'all', plan: null })}
        >
          All lessons
          <em className="font-mono text-micro leading-none text-faint not-italic">{lessonCount}</em>
        </button>
      </div>
    )}
    <span className="flex-1 max-[720px]:hidden" />
    <Select
      look="compact"
      lead="Project"
      aria-label="Project"
      className="max-[720px]:ml-auto"
      options={projectOptions}
      value={project === 'all' ? 'all' : String(project)}
      onValueChange={(value) => set({ project: value === 'all' ? null : value, plan: null })}
    />
  </div>
);

const LessonsTab = (): ReactElement => {
  const [params, setParams] = useSearchParams();
  const lessonsQuery = useAllLessons();
  const plansQuery = usePlanReviews();
  const projects = useProjects().data;
  const agents = useAgents().data;

  const view = params.get('view') === 'all' ? 'all' : 'plan';
  const project = projectFilterOf(params.get('project'));
  const pickedWord = params.get('plan');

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

  const plans = useMemo(() => plansQuery.data ?? [], [plansQuery.data]);
  const lessons = useMemo(() => lessonsQuery.data ?? [], [lessonsQuery.data]);
  const groups = useMemo(() => groupPlans(plans, project), [plans, project]);
  const shownLessons = lessonsInProject(lessons, plans, project);

  const projectName = (projectId: number): string =>
    projects?.find((one) => one.id === projectId)?.name ?? `project ${projectId}`;
  const planTitle = (id: number): string =>
    plans.find((plan) => plan.id === id)?.title ?? `plan ${id}`;

  const failure = lessonsQuery.error ?? plansQuery.error;
  const loading = lessonsQuery.data === undefined || plansQuery.data === undefined;
  const nothing = !loading && plans.length === 0 && lessons.length === 0;

  const body = (): ReactElement => {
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
          status={statusOf(params.get('status'))}
          onStatus={(next) => set({ status: next === 'all' ? null : next })}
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
        planTitle={planTitle}
        set={set}
      />
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Header
        where={whereOf(project, projectName)}
        view={view}
        nothing={nothing}
        lessonCount={shownLessons.length}
        project={project}
        projectOptions={[
          { value: 'all', label: 'All' },
          ...(projects ?? []).map((one) => ({ value: String(one.id), label: one.name })),
        ]}
        set={set}
      />
      {body()}
    </div>
  );
};

const PAGE_TABS = ['lessons', 'suggestions'] as const;

/**
 * The page: the Lessons tab above, and the Hub suggestions tab for what the owner's agents say the
 * hub needs (components/HubSuggestions.tsx). The tab and the suggestions' status live in the address
 * (?tab=suggestions&filter=filed) beside the Lessons tab's own, so a link or a reload opens them.
 * The suggestions are read, and kept live, while the page is open, so the tab's count of open ones
 * follows an agent's new suggestion from either tab.
 */
export const LessonsPage = (): ReactElement => {
  const [params, setParams] = useSearchParams();
  useSuggestionsSocket();
  const suggestions = useSuggestions().data;
  const page = PAGE_TABS.find((one) => one === params.get('tab')) ?? 'lessons';
  const open = suggestions === undefined ? undefined : suggestionCounts(suggestions).open;

  const setTab = (next: string): void => {
    setParams((current) => {
      const changed = new URLSearchParams(current);
      if (next === 'suggestions') {
        changed.set('tab', next);
      } else {
        changed.delete('tab');
      }
      return changed;
    });
  };
  const setFilter = (status: HubSuggestionStatus): void => {
    setParams((current) => {
      const changed = new URLSearchParams(current);
      if (status === 'open') {
        changed.delete('filter');
      } else {
        changed.set('filter', status);
      }
      return changed;
    });
  };

  return (
    <Tabs value={page} onValueChange={setTab} className="flex h-full min-h-0 flex-col">
      <TabsList aria-label="Lessons page" className="bg-region">
        <TabsTrigger value="lessons">Lessons</TabsTrigger>
        <TabsTrigger value="suggestions" {...(open === undefined ? {} : { count: open })}>
          Hub suggestions
        </TabsTrigger>
      </TabsList>
      <TabsContent value="lessons" className="flex min-h-0 flex-1 flex-col">
        <LessonsTab />
      </TabsContent>
      <TabsContent value="suggestions" className="flex min-h-0 flex-1 flex-col">
        <HubSuggestions status={filterOf(params.get('filter'))} onStatus={setFilter} />
      </TabsContent>
    </Tabs>
  );
};
