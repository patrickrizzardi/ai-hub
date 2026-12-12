import { useQueries } from '@tanstack/react-query';

import { useRequest } from '../../library/api/http';
import { suggestionText } from '../logic/suggestions';
import type { Transcript } from './types';

const pageSize = 1_000;

/**
 * What an observer session sent each session it suggested to, oldest first: read from the
 * receivers' own transcripts, which hold the hub message that carried it. `received` is how many
 * suggestions the observer has made in all; a new one reads the transcripts again.
 */
export const useSuggestionTexts = (
  observerSessionId: string,
  targetIds: ReadonlyArray<string>,
  made: number,
): ReadonlyMap<string, ReadonlyArray<string>> => {
  const request = useRequest();
  return useQueries({
    queries: targetIds.map((targetId) => ({
      queryKey: ['sessions', 'suggestion-texts', observerSessionId, targetId, made] as const,
      queryFn: async (): Promise<Array<string>> => {
        const texts: Array<string> = [];
        for (let after: number | undefined; ;) {
          const page: Transcript = await request(
            'GET',
            `/sessions/${targetId}/messages?limit=${pageSize}${after === undefined ? '' : `&after=${after}`}`,
          );
          texts.push(
            ...page.messages.flatMap((entry) => suggestionText(entry, observerSessionId) ?? []),
          );
          const last = page.messages.at(-1)?.index;
          if (last === undefined || last >= page.total - 1) {
            return texts;
          }
          after = last;
        }
      },
      refetchOnWindowFocus: false,
    })),
    combine: (results) =>
      new Map(targetIds.map((targetId, at) => [targetId, results[at]?.data ?? []] as const)),
  });
};
