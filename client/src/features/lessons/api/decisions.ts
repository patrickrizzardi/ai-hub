import { useQueryClient } from '@tanstack/react-query';
import type { LessonView } from '@shared/validation/Lesson';
import type {
  LessonCardResults,
  LessonDecisionResults,
  LessonReviewPlan,
  PlanReviewResults,
} from '@shared/validation/LessonReview';
import { BULK_MAX } from '@shared/validation/LessonReview';

import { useMemo } from 'react';

import { useRequest } from '../../library/api/http';
import { chunked } from '../logic/ledger';
import { applyLesson, applyPlanReview } from './cache';

interface MadeCard {
  readonly lesson: LessonView;
  readonly cardId: number;
  readonly projectId: number;
}

interface LessonFailure {
  readonly lessonId: number;
  readonly reason: string;
}

interface PlanFailure {
  readonly planId: number;
  readonly reason: string;
}

interface CardsOutcome {
  readonly made: ReadonlyArray<MadeCard>;
  readonly failed: ReadonlyArray<LessonFailure>;
}

interface DecisionOutcome {
  readonly decided: ReadonlyArray<LessonView>;
  readonly failed: ReadonlyArray<LessonFailure>;
}

interface PlanOutcome {
  readonly changed: ReadonlyArray<LessonReviewPlan>;
  readonly failed: ReadonlyArray<PlanFailure>;
}

export interface Decisions {
  readonly makeCards: (lessons: ReadonlyArray<LessonView>) => Promise<CardsOutcome>;
  readonly reject: (lessons: ReadonlyArray<LessonView>, reason: string) => Promise<DecisionOutcome>;
  readonly reopen: (lessons: ReadonlyArray<LessonView>) => Promise<DecisionOutcome>;
  readonly ask: (planIds: ReadonlyArray<number>) => Promise<PlanOutcome>;
  readonly skip: (planIds: ReadonlyArray<number>) => Promise<PlanOutcome>;
  readonly unskip: (planIds: ReadonlyArray<number>) => Promise<PlanOutcome>;
}

const versionedOf = (lesson: LessonView): { id: number; version: number } => ({
  id: lesson.id,
  version: lesson.version,
});

export const useDecisions = (): Decisions => {
  const request = useRequest();
  const client = useQueryClient();

  const inChunks = async <Item, Result>(
    items: ReadonlyArray<Item>,
    send: (chunk: Array<Item>) => Promise<{ results: Array<Result> }>,
  ): Promise<Array<Result>> =>
    (await Promise.all(chunked(items, BULK_MAX).map(send))).flatMap((answer) => answer.results);

  const decideLessons = async (
    path: string,
    lessons: ReadonlyArray<LessonView>,
    extra: { reason?: string },
  ): Promise<DecisionOutcome> => {
    const results = await inChunks(lessons, async (chunk) =>
      request<LessonDecisionResults>('POST', path, {
        lessons: chunk.map(versionedOf),
        ...extra,
      }),
    );
    const decided: Array<LessonView> = [];
    const failed: Array<LessonFailure> = [];
    for (const result of results) {
      if (result.ok) {
        applyLesson(client, result.lesson);
        decided.push(result.lesson);
      } else {
        if (result.current !== null) {
          applyLesson(client, result.current);
        }
        failed.push({ lessonId: result.lessonId, reason: result.error });
      }
    }
    return { decided, failed };
  };

  const changePlans = async (
    path: string,
    planIds: ReadonlyArray<number>,
  ): Promise<PlanOutcome> => {
    const results = await inChunks(planIds, async (chunk) =>
      request<PlanReviewResults>('POST', path, { planIds: chunk }),
    );
    const changed: Array<LessonReviewPlan> = [];
    const failed: Array<PlanFailure> = [];
    for (const result of results) {
      if (result.ok) {
        applyPlanReview(client, result.plan);
        changed.push(result.plan);
      } else {
        failed.push({ planId: result.planId, reason: result.error });
      }
    }
    return { changed, failed };
  };

  return useMemo<Decisions>(
    () => ({
      makeCards: async (lessons) => {
        const results = await inChunks(lessons, async (chunk) =>
          request<LessonCardResults>('POST', '/lessons/cards', { lessons: chunk.map(versionedOf) }),
        );
        const made: Array<MadeCard> = [];
        const failed: Array<LessonFailure> = [];
        for (const result of results) {
          if (result.ok) {
            applyLesson(client, result.lesson);
            made.push({
              lesson: result.lesson,
              cardId: result.card.id,
              projectId: result.card.projectId,
            });
          } else {
            if (result.current !== null) {
              applyLesson(client, result.current);
            }
            failed.push({ lessonId: result.lessonId, reason: result.error });
          }
        }
        return { made, failed };
      },
      reject: async (lessons, reason) => decideLessons('/lessons/reject', lessons, { reason }),
      reopen: async (lessons) => decideLessons('/lessons/reopen', lessons, {}),
      ask: async (planIds) => changePlans('/lesson-reviews/ask', planIds),
      skip: async (planIds) => changePlans('/lesson-reviews/skip', planIds),
      unskip: async (planIds) => changePlans('/lesson-reviews/unskip', planIds),
    }),
    [request, client],
  );
};
