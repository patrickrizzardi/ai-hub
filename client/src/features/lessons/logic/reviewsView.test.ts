import type { LessonReviewsView } from '@shared/validation/LessonReview';
import { AAR_STUCK_AFTER_MS } from '@shared/validation/LessonReview';
import { expect, test } from 'bun:test';

import { lessonOf, planOf } from '../testPlans';
import {
  allPlans,
  flipStuck,
  groupOfPlan,
  nextStuckAtMs,
  withLesson,
  withPlanRow,
} from './reviewsView';

const viewOf = (...plans: ReturnType<typeof planOf>[]): LessonReviewsView => {
  const groups: LessonReviewsView['groups'] = {
    toDecide: [],
    reviewStuck: [],
    reviewBeingWritten: [],
    closedNeverReviewed: [],
    allDecided: [],
  };
  for (const plan of plans) {
    groups[plan.group].push(plan);
  }
  return { now: '2026-12-24T10:00:00.000Z', stuckAfterMs: AAR_STUCK_AFTER_MS, groups };
};

const writing = (id: number, stuckAt: string): ReturnType<typeof planOf> => ({
  ...planOf(id, 1, { state: 'beingWritten', stuckAt, aarStartedAt: '2026-12-23T10:00:00.000Z' }),
  group: 'reviewBeingWritten',
});

test('High: a being-written plan stays under review being written until its stuckAt, then flips to stuck in the stuck group', () => {
  const view = viewOf(writing(5, '2026-12-24T10:00:00.000Z'));
  const stuckAtMs = Date.parse('2026-12-24T10:00:00.000Z');

  expect(flipStuck(view, stuckAtMs - 1)).toBe(view);
  const flipped = flipStuck(view, stuckAtMs);
  expect(flipped.groups.reviewBeingWritten).toEqual([]);
  expect(flipped.groups.reviewStuck.map((plan) => [plan.plan.id, plan.plan.state])).toEqual([
    [5, 'stuck'],
  ]);
});

test('High: a being-written plan with lessons to decide that turns stuck stays in to decide with its state stuck', () => {
  const plan = {
    ...planOf(6, 1, {
      state: 'beingWritten',
      stuckAt: '2026-12-24T09:00:00.000Z',
      lessons: [lessonOf(60, 6)],
    }),
  };
  const flipped = flipStuck(viewOf(plan), Date.parse('2026-12-24T10:00:00.000Z'));

  expect(flipped.groups.toDecide.map((one) => [one.plan.id, one.plan.state])).toEqual([
    [6, 'stuck'],
  ]);
});

test('High: the next stuck time is the earliest stuckAt among being-written plans, and null when none waits', () => {
  const view = viewOf(
    writing(5, '2026-12-24T12:00:00.000Z'),
    writing(4, '2026-12-24T11:00:00.000Z'),
    planOf(3, 1),
  );

  expect(nextStuckAtMs(view)).toBe(Date.parse('2026-12-24T11:00:00.000Z'));
  expect(nextStuckAtMs(viewOf(planOf(3, 1)))).toBeNull();
});

test('High: a pushed lesson that was decided moves its plan out of to decide into all decided and recounts it', () => {
  const view = viewOf(planOf(7, 1, { lessons: [lessonOf(70, 7)] }));
  const decided = lessonOf(70, 7, {
    status: 'approved',
    toDecide: false,
    cardTaskId: 3850,
    cardProjectId: 1,
    version: 3,
  });

  const next = withLesson(view, decided);

  expect(next?.groups.toDecide).toEqual([]);
  const moved = next?.groups.allDecided[0];
  expect(moved?.counts).toEqual({ toDecide: 0, carded: 1, rejected: 0, other: 0, total: 1 });
  expect(moved?.unlinked[0]?.cardTaskId).toBe(3850);
});

test('High: a pushed lesson older than the held one is ignored, so a late frame cannot undo a decision', () => {
  const held = lessonOf(70, 7, { version: 3, toDecide: false, status: 'approved' });
  const view = viewOf(planOf(7, 1, { lessons: [held] }));

  const next = withLesson(view, lessonOf(70, 7, { version: 1 }));

  expect(next).toBe(view);
});

test('High: a pushed lesson of a plan the page does not hold asks for a reload by answering null', () => {
  expect(withLesson(viewOf(planOf(7, 1)), lessonOf(80, 99))).toBeNull();
});

test('High: a pushed new lesson with no review item lands in its plan unlinked, in id order', () => {
  const view = viewOf(planOf(7, 1, { lessons: [lessonOf(72, 7)] }));

  const next = withLesson(view, lessonOf(71, 7));

  expect(next?.groups.toDecide[0]?.unlinked.map((lesson) => lesson.id)).toEqual([71, 72]);
});

test('High: a pushed plan row with a lower plan version than the held one is ignored', () => {
  const view = viewOf(planOf(7, 1, { version: 5 }));

  expect(withPlanRow(view, planOf(7, 1, { version: 4 }))).toBe(view);
});

test('High: a pushed plan row moves the plan to the group the row names, newest plan first', () => {
  const view = viewOf(planOf(9, 1), planOf(7, 1));
  const asked = {
    ...planOf(8, 1, { state: 'beingWritten', stuckAt: '2026-12-25T10:00:00.000Z' }),
    group: 'reviewBeingWritten' as const,
  };

  const next = withPlanRow(withPlanRow(view, asked), planOf(8, 1, { version: 2 }));

  expect(allPlans(next).map((plan) => plan.plan.id)).toEqual([9, 8, 7]);
  expect(next.groups.reviewBeingWritten).toEqual([]);
});

test('High: a plan with lessons to decide is in to decide, whatever its review state', () => {
  const plan = planOf(6, 1, { state: 'stuck', lessons: [lessonOf(60, 6)] });

  expect(groupOfPlan(plan)).toBe('toDecide');
  expect(groupOfPlan(planOf(6, 1, { state: 'running' }))).toBe('allDecided');
});
