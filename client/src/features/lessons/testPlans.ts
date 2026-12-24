import type { LessonView } from '@shared/validation/Lesson';
import type { LessonReviewPlan } from '@shared/validation/LessonReview';
import { approvedLesson } from '../inbox/testCards';

export const lessonOf = (id: number, planId: number, over: Partial<LessonView> = {}): LessonView =>
  approvedLesson({
    id,
    fromPlanId: planId,
    class: `Lesson ${id} class`,
    status: 'pending',
    toDecide: true,
    version: 1,
    ...over,
  });

const stamp = '2026-12-20T10:00:00.000Z';

export const planOf = (
  id: number,
  projectId: number,
  over: {
    readonly state?: LessonReviewPlan['plan']['state'];
    readonly stuckAt?: string | null;
    readonly aarStartedAt?: string | null;
    readonly lessons?: ReadonlyArray<LessonView>;
    readonly version?: number;
  } = {},
): LessonReviewPlan => {
  const lessons = over.lessons ?? [];
  const toDecide = lessons.filter((lesson) => lesson.toDecide).length;
  const counts = {
    toDecide,
    carded: 0,
    rejected: 0,
    other: lessons.length - toDecide,
    total: lessons.length,
  };
  return {
    group: toDecide > 0 ? 'toDecide' : 'allDecided',
    plan: {
      id,
      projectId,
      title: `Plan ${id} title`,
      version: over.version ?? 1,
      finished: true,
      closedAt: stamp,
      aarStartedAt: over.aarStartedAt ?? null,
      aar: null,
      state: over.state ?? 'reviewed',
      stuckAt: over.stuckAt ?? null,
      skippedAt: null,
      leaderAgentId: 1,
    },
    review: null,
    unlinked: [...lessons],
    counts,
  };
};
