import type { SuggestionTexts } from '@shared/validation/SuggestionTexts';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';

import { useRequest } from '../../library/api/http';

const noTexts: ReadonlyMap<string, ReadonlyArray<string>> = new Map();

/**
 * What an observer session sent each session it suggested to, oldest first, in one request.
 * `made` is how many suggestions the observer has made in all; a new one reads the texts again.
 */
export const useSuggestionTexts = (
  observerSessionId: string,
  targetIds: ReadonlyArray<string>,
  made: number,
): ReadonlyMap<string, ReadonlyArray<string>> => {
  const request = useRequest();
  const targets = targetIds.join(',');
  const { data } = useQuery({
    queryKey: ['sessions', 'suggestion-texts', observerSessionId, targets, made] as const,
    queryFn: async (): Promise<SuggestionTexts> =>
      request('GET', `/sessions/${observerSessionId}/suggestion-texts?targets=${targets}`),
    enabled: targetIds.length > 0,
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[2] === observerSessionId ? previous : undefined,
    refetchOnWindowFocus: false,
  });
  return useMemo(
    () =>
      data === undefined
        ? noTexts
        : new Map(targetIds.map((targetId) => [targetId, data.texts[targetId] ?? []] as const)),
    [data, targetIds],
  );
};
