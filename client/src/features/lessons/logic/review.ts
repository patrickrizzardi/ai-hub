import type { ChangeTargetKind, LessonStatus, LessonView } from '@shared/validation/Lesson';
import { changeTargetKinds, lessonStatuses, OWNER_MOVES } from '@shared/validation/Lesson';
import type { PlanReviewRow } from '@shared/validation/PlanReview';

/*
 * The Lessons page's grouping (docs/mockups/lessons-page.html): the finished plans by where their
 * after action review stands, every lesson by what it changes, and the owner's moves on a lesson.
 */

/** Where a plan's review stands: answered (clean or troubled), asked and waiting, or never asked. */
export type ReviewState = 'troubled' | 'clean' | 'waiting' | 'none';

export const reviewStateOf = (plan: PlanReviewRow): ReviewState => {
  if (plan.aar !== null) {
    return plan.aar.kind;
  }
  return plan.aarStartedAt === null ? 'none' : 'waiting';
};

/** All projects, the plans with no project, or one project by id. */
export type ProjectFilter = 'all' | 'none' | number;

export const inProject = (projectId: number | null, filter: ProjectFilter): boolean =>
  filter === 'all' || (filter === 'none' ? projectId === null : projectId === filter);

export interface PlanGroups {
  /** Asked, and the leader has not answered: the most recently asked first. */
  readonly inProgress: ReadonlyArray<PlanReviewRow>;
  /** Answered: the most recently answered first. */
  readonly reviewed: ReadonlyArray<PlanReviewRow>;
  /** Every card closed and never asked: the most recently closed first. */
  readonly notReviewed: ReadonlyArray<PlanReviewRow>;
}

const newest =
  (at: (plan: PlanReviewRow) => string | null) =>
  (a: PlanReviewRow, b: PlanReviewRow): number =>
    Date.parse(at(b) ?? '') - Date.parse(at(a) ?? '') || b.id - a.id;

/**
 * The finished plans in the project filter, by review state. A plan only a lesson links to, with a
 * card still open and no review asked, is in none of them.
 */
export const groupPlans = (
  plans: ReadonlyArray<PlanReviewRow>,
  filter: ProjectFilter,
): PlanGroups => {
  const shown = plans.filter((plan) => inProject(plan.projectId, filter));
  return {
    inProgress: shown
      .filter((plan) => reviewStateOf(plan) === 'waiting')
      .sort(newest((plan) => plan.aarStartedAt)),
    reviewed: shown
      .filter((plan) => plan.aar !== null)
      .sort(newest((plan) => plan.aar?.submittedAt ?? null)),
    notReviewed: shown
      .filter((plan) => plan.finished && reviewStateOf(plan) === 'none')
      .sort(newest((plan) => plan.closedAt)),
  };
};

/** The plans in the order the list draws them: in progress, reviewed, not reviewed. */
export const listedPlans = (groups: PlanGroups): ReadonlyArray<PlanReviewRow> => [
  ...groups.inProgress,
  ...groups.reviewed,
  ...groups.notReviewed,
];

/** The lessons whose plan is in the project filter; a lesson whose plan is unknown shows under All. */
export const lessonsInProject = (
  lessons: ReadonlyArray<LessonView>,
  plans: ReadonlyArray<PlanReviewRow>,
  filter: ProjectFilter,
): ReadonlyArray<LessonView> => {
  if (filter === 'all') {
    return lessons;
  }
  const projectOf = new Map(plans.map((plan) => [plan.id, plan.projectId]));
  return lessons.filter((lesson) => {
    const projectId = projectOf.get(lesson.fromPlanId);
    return projectId !== undefined && inProject(projectId, filter);
  });
};

/** How many lessons are in each status, and in all. */
export const statusCounts = (
  lessons: ReadonlyArray<LessonView>,
): Readonly<Record<LessonStatus | 'all', number>> => {
  const counts = { all: lessons.length } as Record<LessonStatus | 'all', number>;
  for (const status of lessonStatuses) {
    counts[status] = lessons.filter((lesson) => lesson.status === status).length;
  }
  return counts;
};

export interface TargetGroup {
  readonly kind: ChangeTargetKind;
  readonly lessons: ReadonlyArray<LessonView>;
}

/**
 * The lessons in the status filter, grouped by what they change, in the order the change kinds are
 * listed (planning question, rule, runbook, agent, tool, check); an empty group is left out. Each
 * group keeps the order it is given.
 */
export const groupByTarget = (
  lessons: ReadonlyArray<LessonView>,
  status: LessonStatus | 'all',
): ReadonlyArray<TargetGroup> => {
  const shown = lessons.filter((lesson) => status === 'all' || lesson.status === status);
  return changeTargetKinds
    .map((kind) => ({ kind, lessons: shown.filter((lesson) => lesson.changeTargetKind === kind) }))
    .filter((group) => group.lessons.length > 0);
};

/** The moves the owner may make on a lesson from its status, as the lesson route allows them. */
export type OwnerMove = 'approved' | 'archived' | 'applied';

export const ownerMovesOf = (status: LessonStatus): ReadonlyArray<OwnerMove> =>
  (OWNER_MOVES[status] ?? []).filter(
    (move): move is OwnerMove => move === 'approved' || move === 'archived' || move === 'applied',
  );
