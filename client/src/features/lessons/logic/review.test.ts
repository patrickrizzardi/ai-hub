import type { LessonView } from '@shared/validation/Lesson';
import type { PlanReviewRow } from '@shared/validation/PlanReview';
import { expect, test } from 'bun:test';

import { groupByTarget, groupPlans, lessonsInProject } from './review';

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
  fromPlanId: 1,
  appliedPlanIds: [],
  version: 1,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  ...over,
});

// Medium tier. Bug caught: a plan put in the wrong review group (an asked one as not reviewed, an
// unfinished lesson-only plan listed at all), a group in the wrong order, or the project filter
// letting another project's plan or a no-project plan through.
test('plans group by review state, newest first in each, inside the project filter', () => {
  const plans = [
    plan(1, { aarStartedAt: '2026-11-01T00:00:00Z' }),
    plan(2, { aarStartedAt: '2026-11-03T00:00:00Z' }),
    plan(3, { aarStartedAt: '2026-11-01T00:00:00Z', aar: answered('2026-11-02T00:00:00Z') }),
    plan(4, { aar: answered('2026-11-05T00:00:00Z') }),
    plan(5, { closedAt: '2026-10-30T00:00:00Z' }),
    plan(6, { closedAt: '2026-10-31T00:00:00Z' }),
    plan(7, { finished: false }),
    plan(8, { projectId: null, closedAt: '2026-10-01T00:00:00Z' }),
    plan(9, { projectId: 2, aar: answered('2026-11-09T00:00:00Z') }),
  ];
  const ids = (rows: ReadonlyArray<PlanReviewRow>): Array<number> => rows.map((row) => row.id);
  const all = groupPlans(plans, 'all');
  expect([ids(all.inProgress), ids(all.reviewed), ids(all.notReviewed)]).toEqual([
    [2, 1],
    [9, 4, 3],
    [6, 5, 8],
  ]);
  const one = groupPlans(plans, 1);
  expect([ids(one.inProgress), ids(one.reviewed), ids(one.notReviewed)]).toEqual([
    [2, 1],
    [4, 3],
    [6, 5],
  ]);
  expect(ids(groupPlans(plans, 'none').notReviewed)).toEqual([8]);
});

// Medium tier. Bug caught: All lessons showing a group with nothing in it, groups out of the change
// kinds' order, the status filter letting other statuses through, or the project filter keeping a
// lesson of another project's plan.
test('lessons group by what they change, filtered by status and by their plan project', () => {
  const lessons = [
    lesson(1, { changeTargetKind: 'check' }),
    lesson(2, { changeTargetKind: 'planQuestion', status: 'approved' }),
    lesson(3, { changeTargetKind: 'planQuestion' }),
    lesson(4, { changeTargetKind: 'rule', fromPlanId: 2 }),
  ];
  const kinds = (status: Parameters<typeof groupByTarget>[1]): Array<[string, Array<number>]> =>
    groupByTarget(lessons, status).map((group) => [group.kind, group.lessons.map((one) => one.id)]);
  expect(kinds('all')).toEqual([
    ['planQuestion', [2, 3]],
    ['rule', [4]],
    ['check', [1]],
  ]);
  expect(kinds('approved')).toEqual([['planQuestion', [2]]]);
  expect(kinds('applied')).toEqual([]);
  const plans = [plan(1), plan(2, { projectId: 7 })];
  expect(lessonsInProject(lessons, plans, 7).map((one) => one.id)).toEqual([4]);
});
