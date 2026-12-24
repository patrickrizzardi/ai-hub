import type { AarItemKind } from '@shared/validation/Aar';
import type { LessonView } from '@shared/validation/Lesson';
import type {
  LessonReviewPlan,
  LessonReviewsView,
  ReviewGroup,
} from '@shared/validation/LessonReview';
import { reviewGroups } from '@shared/validation/LessonReview';

export type LedgerSection = NonNullable<LessonReviewPlan['review']>['sections'][number];
export type LedgerItem = LedgerSection['items'][number];

export interface ReviewsData {
  readonly view: LessonReviewsView;
  readonly clockOffsetMs: number;
}

export const reviewsDataOf = (view: LessonReviewsView, arrivedAtMs: number): ReviewsData => ({
  view,
  clockOffsetMs: Date.parse(view.now) - arrivedAtMs,
});

export const serverNowMs = (data: ReviewsData, clientNowMs: number): number =>
  clientNowMs + data.clockOffsetMs;

export const allPlans = (view: LessonReviewsView): ReadonlyArray<LessonReviewPlan> =>
  reviewGroups.flatMap((group) => view.groups[group]);

export const lessonsOfPlan = (plan: LessonReviewPlan): ReadonlyArray<LessonView> => [
  ...(plan.review?.sections.flatMap((section) => section.items.flatMap((item) => item.lessons)) ??
    []),
  ...plan.unlinked,
];

export const toDecideOf = (plan: LessonReviewPlan): ReadonlyArray<LessonView> =>
  lessonsOfPlan(plan).filter((lesson) => lesson.toDecide);

const groupOfState: Record<LessonReviewPlan['plan']['state'], ReviewGroup> = {
  stuck: 'reviewStuck',
  beingWritten: 'reviewBeingWritten',
  neverReviewed: 'closedNeverReviewed',
  running: 'allDecided',
  reviewed: 'allDecided',
};

export const groupOfPlan = (plan: LessonReviewPlan): ReviewGroup =>
  plan.counts.toDecide > 0 ? 'toDecide' : groupOfState[plan.plan.state];

const countsOf = (plan: LessonReviewPlan): LessonReviewPlan['counts'] => {
  const lessons = lessonsOfPlan(plan);
  const toDecide = lessons.filter((lesson) => lesson.toDecide).length;
  const carded = lessons.filter((lesson) => !lesson.toDecide && lesson.cardTaskId !== null).length;
  const rejected = lessons.filter((lesson) => lesson.status === 'archived').length;
  return {
    toDecide,
    carded,
    rejected,
    other: lessons.length - toDecide - carded - rejected,
    total: lessons.length,
  };
};

const newestPlanFirst = (a: LessonReviewPlan, b: LessonReviewPlan): number => b.plan.id - a.plan.id;

const withPlanIn = (
  view: LessonReviewsView,
  plan: LessonReviewPlan,
  group: ReviewGroup,
): LessonReviewsView => {
  const placed: LessonReviewPlan = { ...plan, group };
  const groups = { ...view.groups };
  for (const name of reviewGroups) {
    const without = view.groups[name].filter((held) => held.plan.id !== plan.plan.id);
    groups[name] = name === group ? [...without, placed].sort(newestPlanFirst) : without;
  }
  return { ...view, groups };
};

const planHeld = (view: LessonReviewsView, planId: number): LessonReviewPlan | undefined =>
  allPlans(view).find((held) => held.plan.id === planId);

export const withPlanRow = (view: LessonReviewsView, row: LessonReviewPlan): LessonReviewsView => {
  const held = planHeld(view, row.plan.id);
  if (held !== undefined && held.plan.version > row.plan.version) {
    return view;
  }
  return withPlanIn(view, row, row.group);
};

const byLessonId = (a: LessonView, b: LessonView): number => a.id - b.id;

type ItemLessons = (
  lessons: ReadonlyArray<LessonView>,
  kind: AarItemKind,
  number: number,
) => ReadonlyArray<LessonView>;

const mapItemLessons = (
  sections: ReadonlyArray<LedgerSection>,
  change: ItemLessons,
): Array<LedgerSection> =>
  sections.map((section) => ({
    ...section,
    items: section.items.map((item) => ({
      ...item,
      lessons: [...change(item.lessons, section.kind, item.number)],
    })),
  }));

const namesAnItem = (plan: LessonReviewPlan, lesson: LessonView): boolean => {
  const ref = lesson.aarItem;
  return (
    ref !== null &&
    (plan.review?.sections.some(
      (section) =>
        section.kind === ref.kind && section.items.some((item) => item.number === ref.number),
    ) ??
      false)
  );
};

const planWithSwappedLesson = (plan: LessonReviewPlan, lesson: LessonView): LessonReviewPlan => ({
  ...plan,
  review:
    plan.review === null
      ? null
      : {
          ...plan.review,
          sections: mapItemLessons(plan.review.sections, (lessons) =>
            lessons.map((held) => (held.id === lesson.id ? lesson : held)),
          ),
        },
  unlinked: plan.unlinked.map((held) => (held.id === lesson.id ? lesson : held)),
});

const planWithNewLesson = (plan: LessonReviewPlan, lesson: LessonView): LessonReviewPlan => {
  const ref = lesson.aarItem;
  if (plan.review === null || ref === null || !namesAnItem(plan, lesson)) {
    return { ...plan, unlinked: [...plan.unlinked, lesson].sort(byLessonId) };
  }
  return {
    ...plan,
    review: {
      ...plan.review,
      sections: mapItemLessons(plan.review.sections, (lessons, kind, number) =>
        kind === ref.kind && number === ref.number
          ? [...lessons, lesson].sort(byLessonId)
          : lessons,
      ),
    },
  };
};

const planWithLesson = (plan: LessonReviewPlan, lesson: LessonView): LessonReviewPlan | null => {
  const held = lessonsOfPlan(plan).find((one) => one.id === lesson.id);
  if (held !== undefined && held.version > lesson.version) {
    return null;
  }
  const next =
    held === undefined ? planWithNewLesson(plan, lesson) : planWithSwappedLesson(plan, lesson);
  return { ...next, counts: countsOf(next) };
};

export const withLesson = (
  view: LessonReviewsView,
  lesson: LessonView,
): LessonReviewsView | null => {
  const held = planHeld(view, lesson.fromPlanId);
  if (held === undefined) {
    return null;
  }
  const next = planWithLesson(held, lesson);
  return next === null ? view : withPlanIn(view, next, groupOfPlan(next));
};

const waitsOnLeader = (plan: LessonReviewPlan): boolean =>
  plan.plan.state === 'beingWritten' && plan.plan.stuckAt !== null;

export const nextStuckAtMs = (view: LessonReviewsView): number | null => {
  const times = allPlans(view)
    .filter(waitsOnLeader)
    .map((plan) => Date.parse(plan.plan.stuckAt ?? ''));
  return times.length === 0 ? null : Math.min(...times);
};

export const flipStuck = (view: LessonReviewsView, nowMs: number): LessonReviewsView => {
  let flippedView = view;
  for (const plan of allPlans(view).filter(waitsOnLeader)) {
    if (Date.parse(plan.plan.stuckAt ?? '') <= nowMs) {
      const flipped: LessonReviewPlan = { ...plan, plan: { ...plan.plan, state: 'stuck' } };
      flippedView = withPlanIn(flippedView, flipped, groupOfPlan(flipped));
    }
  }
  return flippedView;
};
