import type { UseQueryResult } from '@tanstack/react-query';
import { useQuery } from '@tanstack/react-query';

export interface MediaProbe {
  readonly status: number;
}

export const useMediaProbe = (url: string, enabled: boolean): UseQueryResult<MediaProbe, Error> =>
  useQuery({
    queryKey: ['proof-media-probe', url],
    enabled,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    queryFn: async (): Promise<MediaProbe> => {
      const answer = await fetch(url, { method: 'HEAD', credentials: 'same-origin' });
      return { status: answer.status };
    },
  });
