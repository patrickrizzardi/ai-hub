import { plural } from '@/lib/words';
import type { LessonReviewsView, ReviewGroup } from '@shared/validation/LessonReview';
import type { ReactElement, RefObject } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Button } from '@/components/ui/Button';

import { useAgents, useProjects } from '../../library/api/queries';
import { useDecisions } from '../api/decisions';
import type { LessonShow, ProjectFilter } from '../logic/ledger';
import { landingOf, oldestStuckDays, viewInProject } from '../logic/ledger';
import { allPlans, toDecideOf } from '../logic/reviewsView';
import { daysWord } from '../logic/words';
import { CardTray } from './CardTray';
import { JumpRail, RailLayout } from './JumpRail';
import type { LessonsActions } from './lessonsContext';
import { LessonsActionsProvider } from './lessonsContext';
import { OtherGroups } from './OtherGroups';
import { SelectionBar } from './SelectionBar';
import { ToDecideSection } from './ToDecideSection';
import { Toast } from './Toast';
import type { LessonsWork } from './useLessonsWork';
import { useLessonsWork } from './useLessonsWork';

const initialFolds: Record<ReviewGroup, boolean> = {
  toDecide: false,
  reviewStuck: false,
  reviewBeingWritten: false,
  closedNeverReviewed: true,
  allDecided: true,
};

const toggled = (held: ReadonlySet<number>, id: number): Set<number> => {
  const next = new Set(held);
  if (!next.delete(id)) {
    next.add(id);
  }
  return next;
};

const NoPlans = ({
  projectLabel,
  onAllProjects,
}: {
  readonly projectLabel: string | null;
  readonly onAllProjects: () => void;
}): ReactElement => (
  <div className="grid justify-items-start gap-2 rounded-control border border-dashed border-line-strong p-4 text-ui leading-normal text-prose">
    <p className="m-0">
      <b className="font-semibold">
        {projectLabel === null
          ? 'No plan has lessons or a review yet.'
          : `No plan in ${projectLabel} has lessons or a review yet.`}
      </b>{' '}
      Plans show here once their last card closes.
    </p>
    {projectLabel === null ? null : (
      <Button
        size="sm"
        variant="secondary"
        className="min-h-7 max-sm:min-h-10"
        onClick={onAllProjects}
      >
        Show all projects
      </Button>
    )}
  </div>
);

const Summary = ({
  groups,
  nowMs,
  onJumpStuck,
}: {
  readonly groups: LessonReviewsView['groups'];
  readonly nowMs: number;
  readonly onJumpStuck: () => void;
}): ReactElement => {
  const decideCount = groups.toDecide.reduce((sum, plan) => sum + plan.counts.toDecide, 0);
  const stuck = groups.reviewStuck;
  return (
    <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1.5 text-ui leading-normal text-dim">
      <h1 className="m-0 text-title leading-normal font-semibold tracking-[-0.015em] text-fg">
        Lessons
      </h1>
      <span>
        {decideCount} to decide in {groups.toDecide.length} plan
        {groups.toDecide.length === 1 ? '' : 's'}
      </span>
      {stuck.length === 0 ? null : (
        <a
          href="#g-stuck"
          className="text-warn no-underline hover:underline"
          onClick={(event) => {
            event.preventDefault();
            onJumpStuck();
          }}
        >
          ◆ {plural(stuck.length, 'review')} stuck, oldest {daysWord(oldestStuckDays(stuck, nowMs))}
        </a>
      )}
    </div>
  );
};

const useOpenFirstPlan = (
  firstPlanId: number | undefined,
  open: (planId: number) => void,
): void => {
  const opened = useRef(false);
  useEffect(() => {
    if (!opened.current && firstPlanId !== undefined) {
      opened.current = true;
      open(firstPlanId);
    }
  }, [firstPlanId, open]);
};

const useScrollTo = (
  scroller: RefObject<HTMLDivElement | null>,
): { jumpTo: (id: string) => void } => {
  const [target, setTarget] = useState<string | null>(null);
  useEffect(() => {
    const column = scroller.current;
    const element = target === null ? null : document.getElementById(target);
    if (column !== null && element !== null) {
      const offset =
        element.getBoundingClientRect().top - column.getBoundingClientRect().top + column.scrollTop;
      column.scrollTo({ top: offset });
    }
    setTarget(null);
  }, [target, scroller]);
  return { jumpTo: setTarget };
};

const actionsOf = (
  work: LessonsWork,
  rest: Pick<LessonsActions, 'show' | 'nowMs' | 'agents' | 'projectName' | 'showAllLessons'>,
): LessonsActions => ({
  ...rest,
  selected: work.selected,
  making: work.making,
  rejecting: work.rejecting,
  asking: work.asking,
  askFailures: work.askFailures,
  selectLessons: work.selectLessons,
  makeCards: work.makeCards,
  openReject: work.openReject,
  closeReject: work.closeReject,
  rejectLessons: work.rejectLessons,
  reopenLesson: work.reopenLesson,
  askPlans: work.askPlans,
  skipPlans: work.skipPlans,
});

interface LessonsViewProps {
  readonly view: LessonReviewsView;
  readonly nowMs: number;
  readonly show: LessonShow;
  readonly project: ProjectFilter;
  readonly projectLabel: string | null;
  readonly onShowAll: () => void;
  readonly onAllProjects: () => void;
}

export const LessonsView = ({
  view,
  nowMs,
  show,
  project,
  projectLabel,
  onShowAll,
  onAllProjects,
}: LessonsViewProps): ReactElement => {
  const agents = useAgents().data;
  const projects = useProjects().data;
  const scroller = useRef<HTMLDivElement>(null);
  const { jumpTo } = useScrollTo(scroller);
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());
  const [openedDone, setOpenedDone] = useState<ReadonlySet<number>>(new Set());
  const [folds, setFolds] = useState(initialFolds);

  const groups = useMemo(() => viewInProject(view, project), [view, project]);
  const shownPlans = useMemo(() => allPlans({ ...view, groups }), [view, groups]);
  const openPlan = useCallback(
    (planId: number): void => setExpanded((held) => new Set(held).add(planId)),
    [],
  );
  useOpenFirstPlan(groups.toDecide[0]?.plan.id, openPlan);

  const projectName = useCallback(
    (projectId: number): string =>
      projects?.find((one) => one.id === projectId)?.name ?? `project ${projectId}`,
    [projects],
  );
  const work = useLessonsWork({
    plans: shownPlans,
    decisions: useDecisions(),
    projectName,
    onCardsMade: () => scroller.current?.scrollTo({ top: 0 }),
  });

  const toDecideLessons = groups.toDecide.flatMap((plan) => toDecideOf(plan));
  const barIds = work.making.size > 0 ? work.making : work.selected;
  const barLessons = toDecideLessons.filter((lesson) => barIds.has(lesson.id));
  const projectIdOfPlan = new Map(shownPlans.map((plan) => [plan.plan.id, plan.plan.projectId]));
  const landing = landingOf(
    barLessons.map((lesson) => projectName(projectIdOfPlan.get(lesson.fromPlanId) ?? 0)),
  );

  const jumpToPlan = (planId: number): void => {
    openPlan(planId);
    jumpTo(`plan-${planId}`);
  };
  const jumpToStuck = (): void => {
    setFolds((held) => ({ ...held, reviewStuck: false }));
    jumpTo('g-stuck');
  };

  return (
    <LessonsActionsProvider
      value={actionsOf(work, { show, nowMs, agents, projectName, showAllLessons: onShowAll })}
    >
      <RailLayout
        rail={
          <JumpRail groups={groups} nowMs={nowMs} onJump={jumpToPlan} onJumpStuck={jumpToStuck} />
        }
      >
        <div className="flex min-h-0 min-w-0 flex-col bg-region">
          <div
            ref={scroller}
            className="grid min-h-0 flex-1 content-start gap-[clamp(12px,8px+0.6vw,20px)] overflow-auto p-[clamp(12px,8px+1vw,28px)] pb-12"
          >
            {shownPlans.length === 0 ? (
              <>
                <h1 className="m-0 text-title leading-normal font-semibold tracking-[-0.015em] text-fg">
                  Lessons
                </h1>
                <NoPlans projectLabel={projectLabel} onAllProjects={onAllProjects} />
              </>
            ) : (
              <>
                <Summary groups={groups} nowMs={nowMs} onJumpStuck={jumpToStuck} />
                {work.tray === null ? null : (
                  <CardTray
                    tray={work.tray}
                    retrying={work.making.size > 0}
                    onRetry={work.retryTray}
                    onDismiss={work.dismissTray}
                  />
                )}
                <ToDecideSection
                  plans={groups.toDecide}
                  show={show}
                  projectLabel={projectLabel}
                  expanded={expanded}
                  onToggle={(planId) => setExpanded((held) => toggled(held, planId))}
                  onShowAll={onShowAll}
                />
                <OtherGroups
                  groups={groups}
                  folds={folds}
                  onFold={(group) => setFolds((held) => ({ ...held, [group]: !held[group] }))}
                  openedDone={openedDone}
                  onToggleDone={(planId) => setOpenedDone((held) => toggled(held, planId))}
                />
              </>
            )}
          </div>
          {barLessons.length === 0 ? null : (
            <SelectionBar
              count={barLessons.length}
              landing={landing}
              making={work.making.size > 0}
              onClear={work.clearSelection}
              onMake={() => work.makeCards(barLessons)}
              onReject={(reason) => work.rejectLessons(barLessons, reason)}
            />
          )}
        </div>
      </RailLayout>
      {work.toast === null ? null : <Toast toast={work.toast} onDismiss={work.dismissToast} />}
    </LessonsActionsProvider>
  );
};
