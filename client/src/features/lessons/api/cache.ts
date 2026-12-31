import type { QueryClient } from '@tanstack/react-query';
import type { TaskView } from '@shared/validation/Board';
import type { LessonView } from '@shared/validation/Lesson';
import type { LessonReviewPlan } from '@shared/validation/LessonReview';

import { inBackground } from '@/lib/background';
import { readAgainWhenOut } from '@/lib/readAgainWhenOut';
import { newestBy } from '@/lib/sort';

import type { ReviewsData } from '../logic/reviewsView';
import { allPlans, withLesson, withPlanRow } from '../logic/reviewsView';

import { applyVersionedToList } from './applyVersionedToList';

export const lessonsKeys = {
  all: ['lessons'] as const,
  list: ['lessons', 'list'] as const,
  reviews: ['lessons', 'reviews'] as const,
};

const newestFirst = newestBy((lesson: LessonView) => lesson.createdAt);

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
  applyVersionedToList(client, lessonsKeys.list, lesson, newestFirst);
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
