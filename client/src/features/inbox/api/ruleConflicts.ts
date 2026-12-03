import type { UseQueryResult } from '@tanstack/react-query';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { RuleConflictViews } from '@shared/validation/RuleSync';
import { RuleConflictViewsSchema } from '@shared/validation/RuleSync';
import * as v from 'valibot';

import { ApiError, useRequest } from '../../library/api/http';
import { inboxKeys } from './cache';

/** Status of an answer that arrived whole (2xx) but that this page cannot read. */
const UNREADABLE_ANSWER_STATUS = 200;

/** The conflicts list as the hub answered it, or an ApiError naming the first field that breaks the shared schema. */
const readConflicts = (body: unknown): RuleConflictViews => {
  const result = v.safeParse(RuleConflictViewsSchema, body);
  if (!result.success) {
    const [issue] = result.issues;
    throw new ApiError(
      UNREADABLE_ANSWER_STATUS,
      `The hub sent the rule conflicts in a shape this page can't read: ${v.getDotPath(issue) ?? 'the answer itself'} (${issue.message}). The server may be older than this page; reload after it restarts.`,
    );
  }
  return result.output;
};

/**
 * The open "Rule sync conflict" cards with both full texts (GET /rule-sync/conflicts). Read again
 * whenever the set of waiting conflict cards changes (`conflictCardIds`, the ids of the waiting
 * cards titled as conflicts), with the last answer held meanwhile. Nothing is asked while none waits.
 */
export const useRuleConflicts = (
  conflictCardIds: ReadonlyArray<number>,
): UseQueryResult<RuleConflictViews, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: inboxKeys.ruleConflicts(conflictCardIds.join(',')),
    queryFn: async () => readConflicts(await request('GET', '/rule-sync/conflicts')),
    enabled: conflictCardIds.length > 0,
    placeholderData: keepPreviousData,
    retry: false,
  });
};
