import type { LessonView } from '@shared/validation/Lesson';
import type { PlanReviewRow } from '@shared/validation/PlanReview';
import { expect, test } from 'bun:test';

import {
  filterCounts,
  groupByTarget,
  groupPlans,
  lessonsInProject,
  needsYouCounts,
} from './review';

const plan = (id: number, over: Partial<PlanReviewRow> = {}): PlanReviewRow => ({
  id,
  projectId: 1,
  title: `plan ${id}`,
  version: 1,
  finished: true,
  closedAt: null,
  aarStartedAt: null,
  aar: null,
  ...over,
});

const answered = (at: string): PlanReviewRow['aar'] => ({
  kind: 'clean',
  submittedAt: at,
  submittedByAgentId: 1,
});

const lesson = (id: number, over: Partial<LessonView> = {}): LessonView => ({
  id,
  userId: 1,
  class: `lesson ${id}`,
  cause: 'c',
  appliesWhen: 'a',
  changeTargetKind: 'rule',
  changeTarget: 't',
  endState: 'e',
  cost: null,
  instanceTaskId: null,
  instanceSessionId: null,
  status: 'pending',
  statusReason: null,
  writtenByAgentId: 1,
  reviewedByKind: null,
  reviewedByAgentId: null,
  dispatchedSessionId: null,
  dispatchedAt: null,
  appliedByAgentId: null,
  fromPlanId: 1,
  appliedPlanIds: [],
  aarItem: null,
  cardTaskId: null,
  cardProjectId: null,
  toDecide: false,
  reopensTo: null,
  version: 1,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  ...over,
});

// Medium tier. Bug caught: a plan put in the wrong review group (an asked one as not reviewed), an
// open plan with a lesson left out of the list (its lesson hidden) or one with none listed at all, a
// group in the wrong order, or the project filter letting another project's plan through.
test('plans group by review state, newest first in each, inside the project filter', () => {
  const plans = [
    plan(1, { aarStartedAt: '2026-11-01T00:00:00Z' }),
    plan(2, { aarStartedAt: '2026-11-03T00:00:00Z' }),
    plan(3, { aarStartedAt: '2026-11-01T00:00:00Z', aar: answered('2026-11-02T00:00:00Z') }),
    plan(4, { aar: answered('2026-11-05T00:00:00Z') }),
    plan(5, { closedAt: '2026-10-30T00:00:00Z' }),
    plan(6, { closedAt: '2026-10-31T00:00:00Z' }),
    plan(7, { finished: false }),
    plan(8, { finished: false }),
    plan(9, { projectId: 2, aar: answered('2026-11-09T00:00:00Z') }),
  ];
  // plan 8 is open with a lesson; plan 7 is open with none
  const written = [lesson(1, { fromPlanId: 8 })];
  const ids = (rows: ReadonlyArray<PlanReviewRow>): Array<number> => rows.map((row) => row.id);
  const all = groupPlans(plans, 'all', written);
  expect([
    ids(all.writing),
    ids(all.reviewed),
    ids(all.openWithLessons),
    ids(all.notReviewed),
  ]).toEqual([[2, 1], [9, 4, 3], [8], [6, 5]]);
  const one = groupPlans(plans, 1, written);
  expect([
    ids(one.writing),
    ids(one.reviewed),
    ids(one.openWithLessons),
    ids(one.notReviewed),
  ]).toEqual([[2, 1], [4, 3], [8], [6, 5]]);
});

// Low tier (the brief names the bug and its cost: a badge that stays lit for work already handed off). Bug caught: a lesson already sent to an agent still
// counted as needing the owner, an approved-and-sent lesson read as ready to send, or a parked,
// applied or archived lesson counted.
test('what needs the owner is the lessons to decide and the approved ones not yet sent', () => {
  const lessons = [
    lesson(1, { status: 'pending' }),
    lesson(2, { status: 'pending' }),
    lesson(3, { status: 'approved' }),
    lesson(4, { status: 'approved', dispatchedAt: '2026-11-02T00:00:00Z' }),
    // a deleted session keeps dispatchedAt: still sent
    lesson(5, {
      status: 'approved',
      dispatchedAt: '2026-11-02T00:00:00Z',
      dispatchedSessionId: null,
    }),
    lesson(6, { status: 'parked' }),
    lesson(7, { status: 'applied' }),
    lesson(8, { status: 'archived' }),
  ];
  expect(needsYouCounts(lessons)).toEqual({ decide: 2, ready: 1, total: 3 });
  const counts = filterCounts(lessons);
  expect([counts.needs, counts.all, counts.sent, counts.ready, counts.parked]).toEqual([
    3, 8, 2, 1, 1,
  ]);
  expect(
    groupByTarget(lessons, 'needs').flatMap((group) => group.lessons.map((one) => one.id)),
  ).toEqual([1, 2, 3]);
});

// Medium tier. Bug caught: All lessons showing a group with nothing in it, groups out of the change
// kinds' order, the filter letting other lessons through, or the project filter keeping a
// lesson of another project's plan.
test('lessons group by what they change, filtered by state and by their plan project', () => {
  const lessons = [
    lesson(1, { changeTargetKind: 'check' }),
    lesson(2, { changeTargetKind: 'planQuestion', status: 'approved' }),
    lesson(3, { changeTargetKind: 'planQuestion' }),
    lesson(4, { changeTargetKind: 'rule', fromPlanId: 2 }),
  ];
  const kinds = (filter: Parameters<typeof groupByTarget>[1]): Array<[string, Array<number>]> =>
    groupByTarget(lessons, filter).map((group) => [group.kind, group.lessons.map((one) => one.id)]);
  expect(kinds('all')).toEqual([
    ['planQuestion', [2, 3]],
    ['rule', [4]],
    ['check', [1]],
  ]);
  expect(kinds('ready')).toEqual([['planQuestion', [2]]]);
  expect(kinds('applied')).toEqual([]);
  const plans = [plan(1), plan(2, { projectId: 7 })];
  expect(lessonsInProject(lessons, plans, 7).map((one) => one.id)).toEqual([4]);
});
