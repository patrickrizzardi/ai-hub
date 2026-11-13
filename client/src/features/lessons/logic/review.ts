import type { ChangeTargetKind, LessonStatus, LessonView } from '@shared/validation/Lesson';
import { changeTargetKinds, OWNER_MOVES } from '@shared/validation/Lesson';
import type { PlanReviewRow } from '@shared/validation/PlanReview';

/*
 * The Lessons page's grouping (docs/mockups/lessons-page-redesign.html): the plans by where their
 * after action review stands, every lesson by what it changes, which lessons need the owner, and
 * the owner's moves on a lesson.
 */

/**
 * Where a plan's review stands: answered (clean or troubled), asked and waiting on the agent
 * writing it, a plan whose cards are still open, or a finished plan never asked.
 */
export type ReviewState = 'troubled' | 'clean' | 'waiting' | 'open' | 'none';

export const reviewStateOf = (plan: PlanReviewRow): ReviewState => {
  if (plan.aar !== null) {
    return plan.aar.kind;
  }
  if (plan.aarStartedAt !== null) {
    return 'waiting';
  }
  return plan.finished ? 'none' : 'open';
};

/** All projects, or one project by id: every plan belongs to a project. */
export type ProjectFilter = 'all' | number;

export const inProject = (projectId: number, filter: ProjectFilter): boolean =>
  filter === 'all' || projectId === filter;

export interface PlanGroups {
  /** Asked, and the agent has not answered: the most recently asked first. */
  readonly writing: ReadonlyArray<PlanReviewRow>;
  /** Answered: the most recently answered first. */
  readonly reviewed: ReadonlyArray<PlanReviewRow>;
  /** Cards still open, no review asked, but a lesson already links to it: the newest lesson first. */
  readonly openWithLessons: ReadonlyArray<PlanReviewRow>;
  /** Every card closed and never asked: the most recently closed first. */
  readonly notReviewed: ReadonlyArray<PlanReviewRow>;
}

const newest =
  (at: (plan: PlanReviewRow) => string | null) =>
  (a: PlanReviewRow, b: PlanReviewRow): number =>
    Date.parse(at(b) ?? '') - Date.parse(at(a) ?? '') || b.id - a.id;

/**
 * The plans in the project filter, by review state. A plan still open and never asked is listed
 * only once a lesson links to it, so no lesson hides behind a plan the list leaves out.
 */
export const groupPlans = (
  plans: ReadonlyArray<PlanReviewRow>,
  filter: ProjectFilter,
  lessons: ReadonlyArray<LessonView>,
): PlanGroups => {
  const shown = plans.filter((plan) => inProject(plan.projectId, filter));
  const newestLesson = new Map<number, string>();
  for (const lesson of lessons) {
    const held = newestLesson.get(lesson.fromPlanId);
    if (held === undefined || Date.parse(lesson.createdAt) > Date.parse(held)) {
      newestLesson.set(lesson.fromPlanId, lesson.createdAt);
    }
  }
  return {
    writing: shown
      .filter((plan) => reviewStateOf(plan) === 'waiting')
      .sort(newest((plan) => plan.aarStartedAt)),
    reviewed: shown
      .filter((plan) => plan.aar !== null)
      .sort(newest((plan) => plan.aar?.submittedAt ?? null)),
    openWithLessons: shown
      .filter((plan) => reviewStateOf(plan) === 'open' && newestLesson.has(plan.id))
      .sort(newest((plan) => newestLesson.get(plan.id) ?? null)),
    notReviewed: shown
      .filter((plan) => reviewStateOf(plan) === 'none')
      .sort(newest((plan) => plan.closedAt)),
  };
};

/** The plans in the order the list draws them: writing, reviewed, open with lessons, not reviewed. */
export const listedPlans = (groups: PlanGroups): ReadonlyArray<PlanReviewRow> => [
  ...groups.writing,
  ...groups.reviewed,
  ...groups.openWithLessons,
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

/**
 * What a lesson is to the owner, one word each: the status the hub stores, with an approved lesson
 * told apart by whether it went to an agent (`dispatchedAt` stays set when the session is deleted).
 */
export type LessonState = 'pending' | 'ready' | 'sent' | 'parked' | 'applied' | 'archived';

export const lessonStateOf = (lesson: LessonView): LessonState => {
  if (lesson.status === 'approved') {
    return lesson.dispatchedAt === null ? 'ready' : 'sent';
  }
  return lesson.status;
};

/** A lesson the owner has to act on: one to decide, or one approved and not yet sent to an agent. */
export const needsYou = (lesson: LessonView): boolean => {
  const state = lessonStateOf(lesson);
  return state === 'pending' || state === 'ready';
};

/** How many lessons need the owner: to decide, to send, and in all. */
export const needsYouCounts = (
  lessons: ReadonlyArray<LessonView>,
): { readonly decide: number; readonly ready: number; readonly total: number } => {
  const decide = lessons.filter((lesson) => lessonStateOf(lesson) === 'pending').length;
  const ready = lessons.filter((lesson) => lessonStateOf(lesson) === 'ready').length;
  return { decide, ready, total: decide + ready };
};

/** The filter row of All lessons: what needs the owner, every lesson, or one state. */
export type LessonFilter = 'needs' | 'all' | LessonState;

// the order the filter row lists the states: the owner's first, then waiting on an agent, then finished
export const lessonStates: ReadonlyArray<LessonState> = [
  'pending',
  'ready',
  'sent',
  'parked',
  'applied',
  'archived',
];

export const lessonFilters: ReadonlyArray<LessonFilter> = ['needs', 'all', ...lessonStates];

/** The filter the address names, All when it names none or a word that is no filter. */
export const filterOfWord = (word: string | null): LessonFilter =>
  lessonFilters.find((filter) => filter === word) ?? 'all';

const matches = (lesson: LessonView, filter: LessonFilter): boolean => {
  if (filter === 'all') {
    return true;
  }
  return filter === 'needs' ? needsYou(lesson) : lessonStateOf(lesson) === filter;
};

/** How many lessons each filter holds. */
export const filterCounts = (
  lessons: ReadonlyArray<LessonView>,
): Readonly<Record<LessonFilter, number>> => {
  const counts = {} as Record<LessonFilter, number>;
  for (const filter of lessonFilters) {
    counts[filter] = lessons.filter((lesson) => matches(lesson, filter)).length;
  }
  return counts;
};

/** How many lessons each plan wrote, and how many of them need the owner. */
export const lessonsByPlan = (
  lessons: ReadonlyArray<LessonView>,
): ReadonlyMap<number, { readonly total: number; readonly needs: number }> => {
  const byPlan = new Map<number, { total: number; needs: number }>();
  for (const lesson of lessons) {
    const held = byPlan.get(lesson.fromPlanId) ?? { total: 0, needs: 0 };
    held.total += 1;
    held.needs += needsYou(lesson) ? 1 : 0;
    byPlan.set(lesson.fromPlanId, held);
  }
  return byPlan;
};

export interface TargetGroup {
  readonly kind: ChangeTargetKind;
  readonly lessons: ReadonlyArray<LessonView>;
}

/**
 * The lessons in the filter, grouped by what they change, in the order the change kinds are
 * listed (planning question, rule, runbook, agent, tool, check); an empty group is left out. Each
 * group keeps the order it is given.
 */
export const groupByTarget = (
  lessons: ReadonlyArray<LessonView>,
  filter: LessonFilter,
): ReadonlyArray<TargetGroup> => {
  const shown = lessons.filter((lesson) => matches(lesson, filter));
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
