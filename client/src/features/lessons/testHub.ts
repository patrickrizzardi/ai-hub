import type { LessonView } from '@shared/validation/Lesson';
import type { LessonReviewPlan } from '@shared/validation/LessonReview';
import { AAR_STUCK_AFTER_MS, reviewGroups } from '@shared/validation/LessonReview';

import { groupOfPlan, lessonsOfPlan } from './logic/reviewsView';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface Versioned {
  readonly id: number;
  readonly version: number;
}

const mapLessons = (
  plan: LessonReviewPlan,
  change: (lesson: LessonView) => LessonView,
): LessonReviewPlan => ({
  ...plan,
  review:
    plan.review === null
      ? null
      : {
          ...plan.review,
          sections: plan.review.sections.map((section) => ({
            ...section,
            items: section.items.map((item) => ({ ...item, lessons: item.lessons.map(change) })),
          })),
        },
  unlinked: plan.unlinked.map(change),
});

const recounted = (plan: LessonReviewPlan): LessonReviewPlan => {
  const lessons = lessonsOfPlan(plan);
  const toDecide = lessons.filter((lesson) => lesson.toDecide).length;
  const carded = lessons.filter((lesson) => !lesson.toDecide && lesson.cardTaskId !== null).length;
  const rejected = lessons.filter((lesson) => lesson.status === 'archived').length;
  const counts = {
    toDecide,
    carded,
    rejected,
    other: lessons.length - toDecide - carded - rejected,
    total: lessons.length,
  };
  const counted = { ...plan, counts };
  return { ...counted, group: groupOfPlan(counted) };
};

export interface ReviewsHub {
  readonly plans: Map<number, LessonReviewPlan>;
  readonly refuseAsk: Map<number, string>;
  readonly allLessons: () => Array<LessonView>;
  readonly view: () => unknown;
  readonly lessonDecision: (path: string, body: unknown) => Response | undefined;
  readonly planDecision: (path: string, body: unknown) => Response | undefined;
}

export const createReviewsHub = (
  initialPlans: ReadonlyArray<LessonReviewPlan>,
  clock: { now: () => number },
): ReviewsHub => {
  const plans = new Map(initialPlans.map((plan) => [plan.plan.id, plan]));
  const refuseAsk = new Map<number, string>();
  let nextCard = 3850;

  const allLessons = (): Array<LessonView> =>
    [...plans.values()].flatMap((plan) => lessonsOfPlan(plan));
  const findLesson = (id: number): { lesson: LessonView; plan: LessonReviewPlan } | undefined => {
    for (const plan of plans.values()) {
      const lesson = lessonsOfPlan(plan).find((one) => one.id === id);
      if (lesson !== undefined) {
        return { lesson, plan };
      }
    }
    return undefined;
  };
  const writeLesson = (moved: LessonView): void => {
    const held = findLesson(moved.id);
    if (held !== undefined) {
      plans.set(
        held.plan.plan.id,
        recounted(mapLessons(held.plan, (one) => (one.id === moved.id ? moved : one))),
      );
    }
  };

  const view = (): unknown => {
    const groups = Object.fromEntries(reviewGroups.map((group) => [group, [] as Array<unknown>]));
    for (const plan of [...plans.values()].sort((a, b) => b.plan.id - a.plan.id)) {
      groups[plan.group]?.push(plan);
    }
    return {
      now: new Date(clock.now()).toISOString(),
      stuckAfterMs: AAR_STUCK_AFTER_MS,
      groups,
    };
  };

  const decideEach = (
    body: { lessons: Array<Versioned> },
    decide: (held: LessonView) => { lesson: LessonView; extra?: object } | { error: string },
  ): Response =>
    json({
      results: body.lessons.map((item) => {
        const held = findLesson(item.id)?.lesson;
        if (held === undefined) {
          return { lessonId: item.id, ok: false, error: 'Lesson not found', current: null };
        }
        if (held.version !== item.version) {
          return {
            lessonId: item.id,
            ok: false,
            error: 'This lesson changed since you loaded it',
            current: held,
          };
        }
        const decided = decide(held);
        if ('error' in decided) {
          return { lessonId: item.id, ok: false, error: decided.error, current: held };
        }
        writeLesson(decided.lesson);
        return { lessonId: item.id, ok: true, lesson: decided.lesson, ...decided.extra };
      }),
    });

  const lessonDecision = (path: string, body: unknown): Response | undefined => {
    if (path === '/lessons/cards') {
      return decideEach(body as { lessons: Array<Versioned> }, (held) => {
        if (!held.toDecide) {
          return { error: `Lesson ${held.id} already has a card` };
        }
        const projectId = findLesson(held.id)?.plan.plan.projectId ?? 1;
        const cardId = nextCard;
        nextCard += 1;
        return {
          lesson: {
            ...held,
            status: 'approved',
            toDecide: false,
            cardTaskId: cardId,
            cardProjectId: projectId,
            version: held.version + 2,
          },
          extra: { card: { id: cardId, projectId, title: held.class } },
        };
      });
    }
    if (path === '/lessons/reject') {
      const asked = body as { lessons: Array<Versioned>; reason: string };
      return decideEach(asked, (held) =>
        held.toDecide &&
        (held.status === 'pending' || held.status === 'parked' || held.status === 'approved')
          ? {
              lesson: {
                ...held,
                status: 'archived',
                statusReason: asked.reason,
                toDecide: false,
                reopensTo: held.status,
                reviewedByKind: 'owner',
                version: held.version + 1,
              },
            }
          : { error: `Lesson ${held.id} cannot be rejected` },
      );
    }
    if (path === '/lessons/reopen') {
      return decideEach(body as { lessons: Array<Versioned> }, (held) =>
        held.reopensTo === null
          ? { error: 'reopen it with a PATCH to approved' }
          : {
              lesson: {
                ...held,
                status: held.reopensTo,
                statusReason: null,
                toDecide: true,
                reopensTo: null,
                version: held.version + 1,
              },
            },
      );
    }
    return undefined;
  };

  const changePlan = (
    planId: number,
    change: (held: LessonReviewPlan) => LessonReviewPlan | string,
  ): unknown => {
    const held = plans.get(planId);
    if (held === undefined) {
      return { planId, ok: false, error: 'Plan not found' };
    }
    const changed = change(held);
    if (typeof changed === 'string') {
      return { planId, ok: false, error: changed };
    }
    plans.set(planId, changed);
    return { planId, ok: true, plan: changed };
  };

  const planDecision = (path: string, body: unknown): Response | undefined => {
    const { planIds } = body as { planIds: Array<number> };
    const stamp = new Date(clock.now()).toISOString();
    const stuckAt = new Date(clock.now() + AAR_STUCK_AFTER_MS).toISOString();
    const updated = (
      held: LessonReviewPlan,
      plan: Partial<LessonReviewPlan['plan']>,
    ): LessonReviewPlan => {
      const next = { ...held, plan: { ...held.plan, ...plan } };
      return { ...next, group: groupOfPlan(next) };
    };
    if (path === '/lesson-reviews/ask') {
      return json({
        results: planIds.map((planId) =>
          changePlan(
            planId,
            (held) =>
              refuseAsk.get(planId) ??
              updated(held, {
                state: 'beingWritten',
                aarStartedAt: stamp,
                stuckAt,
                skippedAt: null,
              }),
          ),
        ),
      });
    }
    if (path === '/lesson-reviews/skip') {
      return json({
        results: planIds.map((planId) =>
          changePlan(planId, (held) =>
            updated(held, { state: 'neverReviewed', skippedAt: stamp, stuckAt: null }),
          ),
        ),
      });
    }
    if (path === '/lesson-reviews/unskip') {
      return json({
        results: planIds.map((planId) =>
          changePlan(planId, (held) =>
            updated(held, {
              state: held.plan.aarStartedAt === null ? 'neverReviewed' : 'stuck',
              skippedAt: null,
            }),
          ),
        ),
      });
    }
    return undefined;
  };

  return { plans, refuseAsk, allLessons, view, lessonDecision, planDecision };
};
