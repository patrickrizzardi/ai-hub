import type { UseQueryResult } from '@tanstack/react-query';
import { useQuery } from '@tanstack/react-query';
import type { LessonView } from '@shared/validation/Lesson';
import type { LessonReviewsView } from '@shared/validation/LessonReview';

import { useSocketKeptQuery } from '@/lib/socketGate';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import type { ReviewsData } from '../logic/reviewsView';
import { reviewsDataOf } from '../logic/reviewsView';
import { lessonsKeys } from './cache';

export const useAllLessons = (): UseQueryResult<Array<LessonView>, ApiError> => {
  const request = useRequest();
  const kept = useSocketKeptQuery('inbox');
  return useQuery({
    queryKey: lessonsKeys.list,
    queryFn: async () => request('GET', '/lessons'),
    ...kept,
  });
};

export const useToDecideCount = (): number =>
  (useAllLessons().data ?? []).filter((lesson) => lesson.toDecide).length;

export const useLessonReviews = (): UseQueryResult<ReviewsData, ApiError> => {
  const request = useRequest();
  const kept = useSocketKeptQuery('inbox');
  return useQuery({
    queryKey: lessonsKeys.reviews,
    queryFn: async () =>
      reviewsDataOf(await request<LessonReviewsView>('GET', '/lesson-reviews'), Date.now()),
    ...kept,
  });
};
