import type { QueryClient } from '@tanstack/react-query';
import type { TaskView } from '@shared/validation/Board';
import type { LessonView } from '@shared/validation/Lesson';
import type { LessonReviewPlan } from '@shared/validation/LessonReview';

import { inBackground } from '@/lib/background';
import { applyVersioned } from '@/lib/liveCache';

import type { ReviewsData } from '../logic/reviewsView';
import { allPlans, withLesson, withPlanRow } from '../logic/reviewsView';

export const lessonsKeys = {
  all: ['lessons'] as const,
  list: ['lessons', 'list'] as const,
  reviews: ['lessons', 'reviews'] as const,
};

const newestFirst = (a: LessonView, b: LessonView): number =>
  Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id - a.id;

const readAgainWhenOut = (client: QueryClient, queryKey: ReadonlyArray<string>): void => {
  if (client.isFetching({ queryKey }) > 0) {
    inBackground(client.invalidateQueries({ queryKey }));
  }
};

const applyLessonToReviews = (client: QueryClient, lesson: LessonView): void => {
  const held = client.getQueryData<ReviewsData>(lessonsKeys.reviews);
  if (held === undefined) {
    return;
  }
  const next = withLesson(held.view, lesson);
  if (next === null) {
    inBackground(client.invalidateQueries({ queryKey: lessonsKeys.reviews }));
    return;
  }
  client.setQueryData<ReviewsData>(lessonsKeys.reviews, { ...held, view: next });
  readAgainWhenOut(client, lessonsKeys.reviews);
};

export const applyLesson = (client: QueryClient, lesson: LessonView): void => {
  client.setQueryData<Array<LessonView>>(lessonsKeys.list, (list) => {
    if (list === undefined) {
      return undefined;
    }
    const next = applyVersioned(list, lesson, true);
    return next === null ? list : next.sort(newestFirst);
  });
  readAgainWhenOut(client, lessonsKeys.list);
  applyLessonToReviews(client, lesson);
};

export const applyPlanReview = (client: QueryClient, row: LessonReviewPlan): void => {
  const held = client.getQueryData<ReviewsData>(lessonsKeys.reviews);
  if (held === undefined) {
    return;
  }
  client.setQueryData<ReviewsData>(lessonsKeys.reviews, {
    ...held,
    view: withPlanRow(held.view, row),
  });
  readAgainWhenOut(client, lessonsKeys.reviews);
};

const closed = (task: TaskView): boolean => task.status === 'done' || task.status === 'cancelled';

export const onBoardPush = (
  client: QueryClient,
  push: { readonly kind: 'boardPlan' } | { readonly kind: 'task'; readonly row: TaskView },
): void => {
  if (push.kind === 'task') {
    const { planId } = push.row;
    const held = client.getQueryData<ReviewsData>(lessonsKeys.reviews);
    const listed = held === undefined ? [] : allPlans(held.view);
    if (planId === null || (!closed(push.row) && !listed.some((plan) => plan.plan.id === planId))) {
      return;
    }
  }
  inBackground(client.invalidateQueries({ queryKey: lessonsKeys.reviews }));
};
