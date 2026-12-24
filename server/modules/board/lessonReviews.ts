import { Op } from 'sequelize';
import BoardPlan from '../../database/models/BoardPlan';
import Lesson from '../../database/models/Lesson';
import LessonPlan from '../../database/models/LessonPlan';
import PlanSession from '../../database/models/PlanSession';
import type { StoredAar } from '../../../shared/validation/Aar';
import type { LessonView } from '../../../shared/validation/Lesson';
import { AAR_STUCK_AFTER_MS } from '../../../shared/validation/LessonReview';
import type {
  LessonReviewPlan,
  LessonReviewsView,
  ReviewGroup,
  ReviewState,
} from '../../../shared/validation/LessonReview';
import { sectionsOf } from './aarItems';
import { BoardError } from './errors';
import { viewsOf } from './lessons';
import { readPlanReviews } from './planReviews';
import type { PlanReviewReading } from './planReviews';

const iso = (date: Date): string => date.toISOString();

const stateOf = (
  plan: Pick<PlanReviewReading, 'finished' | 'aar' | 'aarStartedAt' | 'skippedAt'>,
  now: Date,
): ReviewState => {
  if (plan.aar !== null) return 'reviewed';
  if (plan.aarStartedAt !== null && plan.skippedAt === null) {
    return now.getTime() - Date.parse(plan.aarStartedAt) >= AAR_STUCK_AFTER_MS
      ? 'stuck'
      : 'beingWritten';
  }
  return plan.finished ? 'neverReviewed' : 'running';
};

const groupOf = (state: ReviewState, toDecide: number): ReviewGroup => {
  if (toDecide > 0) return 'toDecide';
  if (state === 'stuck') return 'reviewStuck';
  if (state === 'beingWritten') return 'reviewBeingWritten';
  if (state === 'neverReviewed') return 'closedNeverReviewed';
  return 'allDecided';
};

const byId = (left: LessonView, right: LessonView): number => left.id - right.id;

const countsOf = (lessons: ReadonlyArray<LessonView>): LessonReviewPlan['counts'] => ({
  toDecide: lessons.filter((lesson) => lesson.toDecide).length,
  carded: lessons.filter((lesson) => lesson.cardTaskId !== null).length,
  rejected: lessons.filter((lesson) => lesson.status === 'archived').length,
  other: lessons.filter(
    (lesson) => !lesson.toDecide && lesson.cardTaskId === null && lesson.status !== 'archived',
  ).length,
  total: lessons.length,
});

interface EntryInput {
  reading: PlanReviewReading;
  stored: StoredAar | null;
  leaderAgentId: number | null;
  lessons: ReadonlyArray<LessonView>;
  now: Date;
}

const stuckAtOf = (reading: PlanReviewReading, state: ReviewState): string | null => {
  if (reading.aarStartedAt === null) return null;
  if (state !== 'stuck' && state !== 'beingWritten') return null;
  return iso(new Date(Date.parse(reading.aarStartedAt) + AAR_STUCK_AFTER_MS));
};

const entryOf = ({
  reading,
  stored,
  leaderAgentId,
  lessons,
  now,
}: EntryInput): LessonReviewPlan => {
  const state = stateOf(reading, now);
  const counts = countsOf(lessons);
  const answering = new Set<number>();
  const sections =
    stored === null
      ? null
      : sectionsOf(stored).map((section) => ({
          kind: section.kind,
          items: section.items.map((item) => {
            const own = lessons
              .filter(
                (lesson) =>
                  lesson.aarItem?.kind === section.kind && lesson.aarItem.number === item.number,
              )
              .toSorted(byId);
            for (const lesson of own) answering.add(lesson.id);
            return { ...item, lessons: own };
          }),
        }));
  return {
    group: groupOf(state, counts.toDecide),
    plan: {
      id: reading.id,
      projectId: reading.projectId,
      title: reading.title,
      version: reading.version,
      finished: reading.finished,
      closedAt: reading.closedAt,
      aarStartedAt: reading.aarStartedAt,
      aar: reading.aar,
      state,
      stuckAt: stuckAtOf(reading, state),
      skippedAt: reading.skippedAt,
      leaderAgentId,
    },
    review: stored === null || sections === null ? null : { kind: stored.kind, sections },
    unlinked: lessons.filter((lesson) => !answering.has(lesson.id)).toSorted(byId),
    counts,
  };
};

const leadersOf = async (
  userId: number,
  planIds: ReadonlyArray<number>,
): Promise<Map<number, number>> => {
  if (planIds.length === 0) return new Map();
  const sessions = await PlanSession.findAll({
    where: {
      userId,
      planId: { [Op.in]: planIds },
      agentId: { [Op.ne]: null },
      sessionId: { [Op.ne]: null },
    },
    order: [['id', 'DESC']],
  });
  const leaders = new Map<number, number>();
  for (const session of sessions) {
    if (session.planId !== null && session.agentId !== null && !leaders.has(session.planId)) {
      leaders.set(session.planId, Number(session.agentId));
    }
  }
  return leaders;
};

const entriesOf = async (
  userId: number,
  readings: ReadonlyArray<PlanReviewReading>,
  now: Date,
): Promise<Array<LessonReviewPlan>> => {
  const planIds = readings.map((reading) => reading.id);
  if (planIds.length === 0) return [];
  const [plans, links, leaders] = await Promise.all([
    BoardPlan.findAll({ attributes: ['id', 'aar'], where: { userId, id: { [Op.in]: planIds } } }),
    LessonPlan.findAll({ where: { userId, kind: 'from', planId: { [Op.in]: planIds } } }),
    leadersOf(userId, planIds),
  ]);
  const lessons = await viewsOf(
    userId,
    await Lesson.findAll({
      where: { userId, id: { [Op.in]: links.map((link) => link.lessonId) } },
      order: [['id', 'ASC']],
    }),
  );
  return readings.map((reading) =>
    entryOf({
      reading,
      stored: plans.find((plan) => plan.id === reading.id)?.aar ?? null,
      leaderAgentId: leaders.get(reading.id) ?? null,
      lessons: lessons.filter((lesson) => lesson.fromPlanId === reading.id),
      now,
    }),
  );
};

export const findLessonReviews = async (userId: number): Promise<LessonReviewsView> => {
  const now = new Date();
  const entries = await entriesOf(userId, await readPlanReviews(userId), now);
  const inGroup = (group: ReviewGroup): Array<LessonReviewPlan> =>
    entries.filter((entry) => entry.group === group);
  return {
    now: iso(now),
    stuckAfterMs: AAR_STUCK_AFTER_MS,
    groups: {
      toDecide: inGroup('toDecide'),
      reviewStuck: inGroup('reviewStuck'),
      reviewBeingWritten: inGroup('reviewBeingWritten'),
      closedNeverReviewed: inGroup('closedNeverReviewed'),
      allDecided: inGroup('allDecided'),
    },
  };
};

export const findLessonReviewPlan = async (
  userId: number,
  planId: number,
): Promise<LessonReviewPlan | null> => {
  const [reading] = await readPlanReviews(userId, { planId });
  if (reading === undefined) return null;
  const [entry] = await entriesOf(userId, [reading], new Date());
  return entry ?? null;
};

export const readLessonReviewPlan = async (
  userId: number,
  planId: number,
): Promise<LessonReviewPlan> => {
  const entry = await findLessonReviewPlan(userId, planId);
  if (entry === null) throw new BoardError(`Plan ${planId} not found`, 'notFound');
  return entry;
};
