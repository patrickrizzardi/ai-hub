import { sequelize } from '../../database/models';
import Lesson from '../../database/models/Lesson';
import type { LessonView } from '../../../shared/validation/Lesson';
import type {
  LessonCardResults,
  LessonDecisionResults,
} from '../../../shared/validation/LessonReview';
import { inOrder } from './bulk';
import type { Outcome } from './bulk';
import { BoardError } from './errors';
import { makeLessonCard } from './lessonCards';
import { isToDecide, publishLesson, viewOf } from './lessons';

interface LessonRequest {
  id: number;
  version: number;
}

type LessonChanges = Partial<
  Pick<
    Lesson,
    | 'status'
    | 'statusReason'
    | 'reviewedByKind'
    | 'reviewedByAgentId'
    | 'rejectedFromStatus'
    | 'rejectedFromReason'
  >
>;

const decisionResult = (
  request: LessonRequest,
  outcome: Outcome<LessonView>,
): LessonDecisionResults['results'][number] =>
  outcome.ok
    ? { lessonId: request.id, ok: true, lesson: outcome.value }
    : { lessonId: request.id, ok: false, error: outcome.error, current: outcome.current };

export const makeCards = async (
  userId: number,
  requests: ReadonlyArray<LessonRequest>,
): Promise<LessonCardResults> => ({
  results: (await inOrder(requests, async (request) => makeLessonCard(userId, request))).map(
    ({ item, outcome }) =>
      outcome.ok
        ? { lessonId: item.id, ok: true, ...outcome.value }
        : { lessonId: item.id, ok: false, error: outcome.error, current: outcome.current },
  ),
});

const decideOne = async (
  userId: number,
  request: LessonRequest,
  decide: (lesson: Lesson) => LessonChanges | null | Promise<LessonChanges | null>,
): Promise<LessonView> => {
  const view = await sequelize.transaction(async (transaction) => {
    const lesson = await Lesson.findOne({
      where: { id: request.id, userId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (lesson === null) throw new BoardError('Lesson not found', 'notFound');
    if (lesson.version !== request.version) {
      throw new BoardError(
        'This lesson changed since you loaded it',
        'conflict',
        await viewOf(userId, lesson, transaction),
      );
    }
    const changes = await decide(lesson);
    if (changes === null) {
      throw new BoardError(
        `Lesson ${lesson.id} is ${lesson.status}, so it cannot take this move`,
        'conflict',
        await viewOf(userId, lesson, transaction),
      );
    }
    await lesson.update({ ...changes, version: lesson.version + 1 }, { transaction });
    return viewOf(userId, lesson, transaction);
  });
  publishLesson(userId, view);
  return view;
};

export const rejectLessons = async (
  userId: number,
  requests: ReadonlyArray<LessonRequest>,
  reason: string,
): Promise<LessonDecisionResults> => {
  const done = await inOrder(requests, async (request) =>
    decideOne(userId, request, (lesson) =>
      isToDecide(lesson) && lesson.status !== 'archived' && lesson.status !== 'applied'
        ? {
            status: 'archived',
            statusReason: reason,
            reviewedByKind: 'owner',
            reviewedByAgentId: null,
            rejectedFromStatus: lesson.status,
            rejectedFromReason: lesson.statusReason,
          }
        : null,
    ),
  );
  return { results: done.map(({ item, outcome }) => decisionResult(item, outcome)) };
};

export const reopenLessons = async (
  userId: number,
  requests: ReadonlyArray<LessonRequest>,
): Promise<LessonDecisionResults> => {
  const done = await inOrder(requests, async (request) =>
    decideOne(userId, request, async (lesson) => {
      if (lesson.status !== 'archived') return null;
      if (lesson.rejectedFromStatus === null) {
        throw new BoardError(
          `Lesson ${lesson.id} was archived by a review, not rejected here, so it has no earlier state to restore: reopen it with a PATCH to approved`,
          'conflict',
          await viewOf(userId, lesson),
        );
      }
      return {
        status: lesson.rejectedFromStatus,
        statusReason: lesson.rejectedFromReason,
        ...(lesson.rejectedFromStatus === 'approved'
          ? {}
          : { reviewedByKind: null, reviewedByAgentId: null }),
        rejectedFromStatus: null,
        rejectedFromReason: null,
      };
    }),
  );
  return { results: done.map(({ item, outcome }) => decisionResult(item, outcome)) };
};
