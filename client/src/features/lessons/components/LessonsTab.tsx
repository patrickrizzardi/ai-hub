import type { LessonView } from '@shared/validation/Lesson';
import type { PlanReviewRow } from '@shared/validation/PlanReview';
import type { ReactElement } from 'react';
import { useEffect, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router';

import { EmptyState } from '@/components/ui/EmptyState';
import { Icon } from '@/components/ui/Icon';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { Spinner } from '@/components/ui/Spinner';
import { describeFailure } from '@/lib/failure';

import { useAgents, useProjects } from '../../library/api/queries';
import type { Agent } from '../../library/api/types';
import type { LessonFilter, PlanGroups, ProjectFilter } from '../logic/review';
import { filterOfWord, groupPlans, lessonsByPlan, needsYouCounts } from '../logic/review';
import { AllLessons } from './AllLessons';
import { None } from './Atoms';
import { PlanList } from './PlanList';
import { BackToPlans, PlanReview } from './PlanReview';
import { TabSection } from './TabLayout';

/*
 * The Lessons tab (docs/mockups/lessons-page-redesign.html), the first of the page's two tabs (the
 * second is Hub suggestions): the after action reviews of plans across every project, beside the
 * Inbox. By plan lists the plans by where their review stands and opens one plan's answers and
 * lessons; All lessons lists every lesson by what it changes, and the phone's strip opens it on
 * Needs you. What is shown lives in the address (?view=all, ?plan=212, ?project=3, ?status=needs),
 * so a link or a reload opens it. On a phone the plan list and the picked plan take turns, as in
 * the Inbox. The view switch and the project picker are the page's (LessonsPage.tsx).
 */

const NoPlans = (): ReactElement => (
  <div className="grid flex-1 place-items-center bg-bg">
    <EmptyState
      icon={<Icon name="lessons" size={17} strokeWidth={1.8} />}
      title="No finished plans yet"
      description="When a plan's last card is done or cancelled, the hub asks the plan's leader what went right, or what went wrong and why. The review and its lessons show here."
    />
  </div>
);

export type SetParams = (changes: Record<string, string | null>) => void;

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
  /** Where the strip leads: the Needs you filter of All lessons. */
  readonly needsTo: string;
  readonly planTitle: (id: number) => string;
  readonly set: SetParams;
}

/** The plan cards; picking one swaps them for its review, and Plans brings them back. */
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
  const scroller = useRef<HTMLElement>(null);
  // a picked plan opens wherever it came from (a card of All lessons can name an unfinished plan)
  const picked = plans.find((plan) => plan.id === pickedId);

  // opening another plan starts at its top
  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 });
  }, [picked?.id]);

  if (pickedId === null) {
    return (
      <PlanList
        groups={groups}
        project={project}
        lessonsOf={(planId) => byPlan.get(planId) ?? { total: 0, needs: 0 }}
        needs={needs}
        needsTo={needsTo}
        onPick={(planId) => set({ plan: String(planId) })}
      />
    );
  }
  return (
    <TabSection label="Plan review" ref={scroller}>
      {picked === undefined ? (
        <>
          <BackToPlans onBack={() => set({ plan: null })} />
          <None>This plan is not listed.</None>
        </>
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
    </TabSection>
  );
};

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

export const LessonsTab = ({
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
        agents={agents}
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
