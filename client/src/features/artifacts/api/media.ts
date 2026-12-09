import type { UseQueryResult } from '@tanstack/react-query';
import { useQuery } from '@tanstack/react-query';

export interface MediaProbe {
  readonly status: number;
}

export const useMediaProbe = (url: string, enabled: boolean): UseQueryResult<MediaProbe> =>
  useQuery({
    queryKey: ['proof-media-probe', url],
    enabled,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    queryFn: async (): Promise<MediaProbe> => {
      const answer = await fetch(url, {
        credentials: 'same-origin',
        headers: { range: 'bytes=0-0' },
      });
      await answer.body?.cancel();
      return { status: answer.status };
    },
  });
