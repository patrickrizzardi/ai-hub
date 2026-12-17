import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LessonSend, LessonView } from '@shared/validation/Lesson';
import { LessonViewSchema } from '@shared/validation/Lesson';
import type { PlanReviewRow } from '@shared/validation/PlanReview';
import * as v from 'valibot';

import { ApiError, useRequest } from '../../library/api/http';
import { sessionKeys } from '../../sessions/api/cache';
import { inBackground } from '@/lib/background';
import type { OwnerMove } from '../logic/review';
import { needsYouCounts } from '../logic/review';
import { applyLesson, lessonsKeys } from './cache';
import { useSocketKeptQuery } from '@/lib/socketGate';

/* The Lessons page's reads and its two writes. Paths follow server/transport/http/lessons.ts and board.ts. */

/** Every lesson, newest first; pushes keep it current (applyLesson, from the app shell's socket). */
export const useAllLessons = (): UseQueryResult<Array<LessonView>, ApiError> => {
  const request = useRequest();
  const kept = useSocketKeptQuery('inbox');
  return useQuery({
    queryKey: lessonsKeys.list,
    queryFn: async () => request('GET', '/lessons'),
    ...kept,
  });
};

/**
 * How many lessons need the owner, across every project: the top bar's Lessons count. Those to
 * decide, and those approved and not yet sent to an agent. Zero until the list is read.
 */
export const useNeedsYouCount = (): number => needsYouCounts(useAllLessons().data ?? []).total;

/** The plans the page reviews: finished, asked, answered, or linked from a lesson. */
export const usePlanReviews = (): UseQueryResult<Array<PlanReviewRow>, ApiError> => {
  const request = useRequest();
  const kept = useSocketKeptQuery('inbox');
  return useQuery({
    queryKey: lessonsKeys.plans,
    queryFn: async () => request('GET', '/board/reviews'),
    ...kept,
  });
};

const LessonConflictSchema = v.object({ error: v.string(), current: LessonViewSchema });

/** The lesson a 409 carries, when the failure is a lesson's conflict. */
export const lessonConflict = (error: unknown): LessonView | null => {
  if (!(error instanceof ApiError) || error.status !== 409) {
    return null;
  }
  const parsed = v.safeParse(LessonConflictSchema, error.body);
  return parsed.success ? parsed.output.current : null;
};

export interface LessonMove {
  readonly lesson: LessonView;
  readonly to: OwnerMove;
  /** The owner's reason, already trimmed: required to archive. */
  readonly reason?: string;
}

/**
 * Moves a lesson as the owner (PATCH /lessons/:id), at the version the owner read. The answer is the
 * lesson whole and is laid over every list with no refetch; a 409 (stale version, or a status it
 * cannot move from) lays the `current` it carries, and the error carries the message.
 */
export const useMoveLesson = (): UseMutationResult<LessonView, ApiError, LessonMove> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ lesson, to, reason }) =>
      request<LessonView>('PATCH', `/lessons/${lesson.id}`, {
        status: to,
        version: lesson.version,
        ...(reason === undefined ? {} : { reason }),
      }),
    onSuccess: (lesson) => applyLesson(client, lesson),
    onError: (error) => {
      const current = lessonConflict(error);
      if (current !== null) {
        applyLesson(client, current);
      }
    },
  });
};

export interface LessonSending {
  readonly lesson: LessonView;
  readonly target: LessonSend['target'];
  readonly message: string;
}

/**
 * Sends a lesson to an agent as the owner (POST /lessons/:id/send), approving it first when it is
 * not approved, at the version the owner read. The answer is the lesson whole, sent, laid over every
 * list; the session list is read again for the session it went to, whose own push may come after.
 * A 409 lays the `current` it carries, which for a send that failed after its approval is the
 * lesson approved and not sent; the error carries what happened.
 */
export const useSendLesson = (): UseMutationResult<LessonView, ApiError, LessonSending> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ lesson, target, message }) =>
      request<LessonView>('POST', `/lessons/${lesson.id}/send`, {
        version: lesson.version,
        target,
        message,
      }),
    onSuccess: (lesson) => {
      applyLesson(client, lesson);
      inBackground(client.invalidateQueries({ queryKey: sessionKeys.every }));
    },
    onError: (error) => {
      const current = lessonConflict(error);
      if (current !== null) {
        applyLesson(client, current);
      }
    },
  });
};
