import type { HubSuggestionStatus } from '@shared/validation/HubSuggestion';
import type { ReactElement } from 'react';
import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router';

import { Button } from '@/components/ui/Button';
import type { SelectOption } from '@/components/ui/Select';
import { Select } from '@/components/ui/Select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/Tabs';
import { cx } from '@/lib/cx';
import { describeFailure } from '@/lib/failure';
import { inBackground } from '@/lib/background';

import { useProjects } from '../library/api/queries';
import { useLessonReviews } from './api/queries';
import { useStuckFlipped } from './api/useStuckFlipped';
import { useSuggestions } from './api/suggestionQueries';
import { HubSuggestions } from './components/HubSuggestions';
import { LessonsView } from './components/LessonsView';
import { RailLayout, RailSkeleton } from './components/JumpRail';
import { LoadingSkeleton } from './components/LoadingSkeleton';
import type { LessonShow, ProjectFilter } from './logic/ledger';
import { projectFilterOf, toDecideCount, viewInProject } from './logic/ledger';
import { filterOf, suggestionCounts } from './logic/suggestions';

type SetParams = (changes: Record<string, string | null>) => void;

const segment = (on: boolean): string =>
  cx(
    'h-7 cursor-pointer border-0 px-2.5 text-label leading-none whitespace-nowrap max-sm:h-10 max-sm:flex-1',
    on
      ? 'bg-hover text-fg shadow-[inset_0_-2px_0_var(--color-acc)]'
      : 'bg-surface text-dim hover:text-fg',
  );

const Controls = ({
  show,
  project,
  projectOptions,
  set,
}: {
  readonly show: LessonShow;
  readonly project: string;
  readonly projectOptions: ReadonlyArray<SelectOption>;
  readonly set: SetParams;
}): ReactElement => (
  <div className="flex items-center gap-3 pr-[clamp(12px,8px+1vw,28px)] max-sm:w-full max-sm:flex-wrap max-sm:gap-2 max-sm:pr-0 sm:ml-auto">
    <div
      role="group"
      aria-label="Show"
      className="inline-flex overflow-hidden rounded-control border border-line-strong max-sm:w-full"
    >
      <button
        type="button"
        aria-pressed={show === 'decide'}
        className={segment(show === 'decide')}
        onClick={() => set({ view: null })}
      >
        To decide
      </button>
      <button
        type="button"
        aria-pressed={show === 'all'}
        className={segment(show === 'all')}
        onClick={() => set({ view: 'all' })}
      >
        All lessons
      </button>
    </div>
    <Select
      look="compact"
      lead="Project"
      aria-label="Project"
      className="max-sm:w-full max-sm:flex-1 max-sm:py-2.5 max-sm:[&>span:last-child]:ml-auto"
      options={projectOptions}
      value={project}
      onValueChange={(value) => set({ project: value === 'all' ? null : value })}
    />
  </div>
);

const LessonsBody = ({
  reviews,
  reviewsNow,
  show,
  project,
  projectLabel,
  set,
}: {
  readonly reviews: ReturnType<typeof useLessonReviews>;
  readonly reviewsNow: ReturnType<typeof useStuckFlipped>;
  readonly show: LessonShow;
  readonly project: ProjectFilter;
  readonly projectLabel: string | null;
  readonly set: SetParams;
}): ReactElement => {
  if (reviewsNow !== undefined) {
    return (
      <LessonsView
        view={reviewsNow.data.view}
        nowMs={reviewsNow.nowMs}
        show={show}
        project={project}
        projectLabel={projectLabel}
        onShowAll={() => set({ view: 'all' })}
        onAllProjects={() => set({ project: null })}
      />
    );
  }
  if (reviews.error !== null) {
    return (
      <RailLayout rail={<RailSkeleton />}>
        <div className="min-w-0 bg-region p-[clamp(12px,8px+1vw,28px)]">
          <div
            role="alert"
            className="grid grid-cols-[16px_minmax(0,1fr)] gap-2 rounded-control border border-crit-edge bg-crit-soft px-3 py-2.5 text-ui leading-[1.55] text-prose"
          >
            <span aria-hidden="true" className="text-crit">
              ✕
            </span>
            <div>
              <p className="m-0 max-w-[80ch]">
                <b className="font-semibold">Couldn’t load lessons.</b>{' '}
                {describeFailure(reviews.error).message} Nothing was changed.
              </p>
              <div className="mt-2">
                <Button
                  size="sm"
                  variant="secondary"
                  className="min-h-7 max-sm:min-h-10"
                  onClick={() => inBackground(reviews.refetch())}
                >
                  Try again
                </Button>
              </div>
            </div>
          </div>
        </div>
      </RailLayout>
    );
  }
  return (
    <RailLayout rail={<RailSkeleton />}>
      <div className="grid min-w-0 content-start gap-[clamp(12px,8px+0.6vw,20px)] bg-region p-[clamp(12px,8px+1vw,28px)]">
        <LoadingSkeleton />
      </div>
    </RailLayout>
  );
};

const PAGE_TABS = ['lessons', 'suggestions'] as const;

export const LessonsPage = (): ReactElement => {
  const [params, setParams] = useSearchParams();
  const suggestions = useSuggestions().data;
  const reviews = useLessonReviews();
  const reviewsNow = useStuckFlipped(reviews.data);
  const projects = useProjects().data;
  const page = PAGE_TABS.find((one) => one === params.get('tab')) ?? 'lessons';
  const open = suggestions === undefined ? undefined : suggestionCounts(suggestions).open;

  const projectFilter = projectFilterOf(params.get('project'));
  const show: LessonShow = params.get('view') === 'all' ? 'all' : 'decide';
  const view = reviewsNow?.data.view;
  const decideCount = useMemo(
    () => (view === undefined ? 0 : toDecideCount(viewInProject(view, projectFilter).toDecide)),
    [view, projectFilter],
  );
  const projectLabel =
    projectFilter === 'all'
      ? null
      : (projects?.find((one) => one.id === projectFilter)?.name ?? `project ${projectFilter}`);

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
      <div className="flex flex-none flex-wrap items-stretch gap-x-3 border-b border-line-solid bg-rail max-sm:gap-y-2 max-sm:pb-2">
        <TabsList aria-label="Lessons page" className="min-h-12 border-b-0 bg-transparent">
          <TabsTrigger
            value="lessons"
            {...(decideCount > 0 ? { count: decideCount, staged: true } : {})}
          >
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
            show={show}
            project={projectFilter === 'all' ? 'all' : String(projectFilter)}
            projectOptions={[
              { value: 'all', label: 'All' },
              ...(projects ?? []).map((one) => ({ value: String(one.id), label: one.name })),
            ]}
            set={set}
          />
        ) : null}
      </div>
      <TabsContent value="lessons" className="flex min-h-0 flex-1 flex-col overflow-auto">
        <LessonsBody
          reviews={reviews}
          reviewsNow={reviewsNow}
          show={show}
          project={projectFilter}
          projectLabel={projectLabel}
          set={set}
        />
      </TabsContent>
      <TabsContent value="suggestions" className="flex min-h-0 flex-1 flex-col">
        <HubSuggestions status={filterOf(params.get('filter'))} onStatus={setFilter} />
      </TabsContent>
    </Tabs>
  );
};
