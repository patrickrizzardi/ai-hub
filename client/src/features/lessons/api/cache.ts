import type { QueryClient } from '@tanstack/react-query';
import type { TaskView } from '@shared/validation/Board';
import type { LessonView } from '@shared/validation/Lesson';
import type { PlanReviewRow } from '@shared/validation/PlanReview';

import { inBackground } from '@/lib/background';
import { applyVersioned } from '@/lib/liveCache';

/*
 * The Lessons page's cache: every lesson (GET /lessons) and the plans it reviews (GET /board/reviews).
 * A lesson written anywhere (a push, the owner's own move, a 409's `current`) is laid over the list
 * by applyLesson, the one entry point for lesson writes, under the shared version rule.
 * The plans' review state arrives in no pushed row (a plan's light row does not carry it), so a push
 * that can move it, the plan's own row or a card of it closing or reopening, reads the list again.
 */

export const lessonsKeys = {
  all: ['lessons'] as const,
  /** Every lesson, newest first (GET /lessons). */
  list: ['lessons', 'list'] as const,
  /** The plans the page reviews, with their review state (GET /board/reviews). */
  plans: ['lessons', 'plans'] as const,
};

/** The order the server lists in: newest first, the later id first among equal times. */
const newestFirst = (a: LessonView, b: LessonView): number =>
  Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id - a.id;

/**
 * A lesson written by anyone laid over the page's list: added when new, swapped when newer, kept
 * otherwise. Every write goes through here: a push (the app shell's socket), the owner's own move,
 * a 409's `current`.
 */
export const applyLesson = (client: QueryClient, lesson: LessonView): void => {
  client.setQueryData<Array<LessonView>>(lessonsKeys.list, (list) => {
    if (list === undefined) {
      return undefined;
    }
    const next = applyVersioned(list, lesson, true);
    return next === null ? list : next.sort(newestFirst);
  });
  // a read still out was built before this write and would put the older list back over it
  if (client.isFetching({ queryKey: lessonsKeys.list }) > 0) {
    inBackground(client.invalidateQueries({ queryKey: lessonsKeys.list }));
  }
};

const closed = (task: TaskView): boolean => task.status === 'done' || task.status === 'cancelled';

/**
 * Reads the plans again after a push that can move a review: the plan's row, a card of a plan
 * closing, or a card of a listed plan changing (a finished plan reopened). Nothing reads while the
 * page is closed; its next open reads afresh.
 */
export const onBoardPush = (
  client: QueryClient,
  push: { readonly kind: 'boardPlan' } | { readonly kind: 'task'; readonly row: TaskView },
): void => {
  if (push.kind === 'task') {
    const { planId } = push.row;
    const listed = client.getQueryData<Array<PlanReviewRow>>(lessonsKeys.plans) ?? [];
    if (planId === null || (!closed(push.row) && !listed.some((plan) => plan.id === planId))) {
      return;
    }
  }
  inBackground(client.invalidateQueries({ queryKey: lessonsKeys.plans }));
};
