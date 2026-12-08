import { useQueries } from '@tanstack/react-query';

import type { SessionQuestionView } from '@shared/validation/SessionQuestion';

import { useRequest } from '../../library/api/http';
import { sessionQuestionsQuery } from '../../sessions/api/questions';

/**
 * Every open question the given sessions' agents asked the owner, oldest first. Each session's list
 * is the one its conversation reads (the same cache key), so an answer given in either place shows
 * in both.
 */
export const useOpenQuestions = (
  sessionIds: ReadonlyArray<string>,
): ReadonlyArray<SessionQuestionView> => {
  const request = useRequest();
  return useQueries({
    queries: sessionIds.map((sessionId) => sessionQuestionsQuery(request, sessionId)),
    combine: (results) =>
      results
        .flatMap((result) => result.data ?? [])
        .filter((question) => question.state === 'open')
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)),
  });
};
