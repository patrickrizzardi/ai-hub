import type { UseQueryResult } from '@tanstack/react-query';
import { useQuery } from '@tanstack/react-query';
import { ApiExchangesSchema } from '@shared/validation/ApiExchanges';
import type { ApiExchanges } from '@shared/validation/ApiExchanges';
import * as v from 'valibot';

import { ApiError, useRequest } from '../../library/api/http';

const ANSWER_NOT_READABLE_STATUS = 200;

export const useApiExchanges = (mediaId: string): UseQueryResult<ApiExchanges, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: ['api-exchanges', mediaId],
    queryFn: async () => {
      const answer = await request<unknown>('GET', `/media/proof/${encodeURIComponent(mediaId)}`);
      const result = v.safeParse(ApiExchangesSchema, answer);
      const [issue] = result.issues ?? [];
      if (issue !== undefined) {
        throw new ApiError(
          ANSWER_NOT_READABLE_STATUS,
          `The hub sent a recording this page can't read: ${v.getDotPath(issue) ?? 'the answer itself'} (${issue.message}).`,
        );
      }
      return result.output;
    },
    retry: (count, error) => error.status !== 404 && count < 2,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
};
