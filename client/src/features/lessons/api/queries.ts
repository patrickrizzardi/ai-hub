import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LessonView } from '@shared/validation/Lesson';
import type { PlanReviewRow } from '@shared/validation/PlanReview';

import { lessonConflict } from '../../inbox/api/queries';
import { applyLesson } from '../../inbox/api/lessonCache';
import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import type { OwnerMove } from '../logic/review';
import { lessonsKeys } from './cache';

/* The Lessons page's reads and its one write. Paths follow server/transport/http/lessons.ts and board.ts. */

/** Every lesson, newest first; pushes keep it current (applyLesson, from the Inbox's socket). */
export const useAllLessons = (): UseQueryResult<Array<LessonView>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: lessonsKeys.list,
    queryFn: async () => request('GET', '/lessons'),
  });
};

/** The plans the page reviews: finished, asked, answered, or linked from a lesson. */
export const usePlanReviews = (): UseQueryResult<Array<PlanReviewRow>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: lessonsKeys.plans,
    queryFn: async () => request('GET', '/board/reviews'),
  });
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
