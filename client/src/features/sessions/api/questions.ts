import type { QueryClient, UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as v from 'valibot';

import { SessionQuestionViewSchema } from '@shared/validation/SessionQuestion';
import type {
  QuestionAnswerBody,
  SessionQuestionList,
  SessionQuestionView,
} from '@shared/validation/SessionQuestion';

import type { Request } from '../../library/api/http';
import { ApiError, useRequest } from '../../library/api/http';
import { sessionKeys } from './cache';

/**
 * Every question the session's agent asked you, oldest first: the cards in its conversation and
 * the header's "Waiting on you". Read on load and again after every reconnect (the socket
 * invalidates every session key), with each pushed question swapped in by `swapQuestion` between
 * reads, so a missed push never leaves an answered or closed question showing as open for long.
 */
export const useSessionQuestions = (
  sessionId: string,
): UseQueryResult<ReadonlyArray<SessionQuestionView>, ApiError> => {
  const request = useRequest();
  return useQuery(sessionQuestionsQuery(request, sessionId));
};

/** The query behind `useSessionQuestions`, for a caller that reads several sessions' questions at once (`useQueries`). */
export const sessionQuestionsQuery = (
  request: Request,
  sessionId: string,
): {
  readonly queryKey: ReturnType<typeof sessionKeys.questions>;
  readonly queryFn: () => Promise<ReadonlyArray<SessionQuestionView>>;
  readonly refetchOnWindowFocus: false;
} => ({
  queryKey: sessionKeys.questions(sessionId),
  queryFn: async () => {
    const { questions } = await request<SessionQuestionList>(
      'GET',
      `/sessions/${sessionId}/questions`,
    );
    return questions;
  },
  refetchOnWindowFocus: false,
});

/**
 * Puts a question into its session's list in place of the one with its id, or at the end when it
 * is new, when that list has been read. A question only moves forward (open, then answered or
 * closed), so a copy that is still open never replaces one that is not: a late push of the open
 * question cannot reopen the card an answer just closed.
 */
export const swapQuestion = (client: QueryClient, question: SessionQuestionView): void => {
  client.setQueryData<ReadonlyArray<SessionQuestionView>>(
    sessionKeys.questions(question.sessionId),
    (held) => {
      if (held === undefined) {
        return undefined;
      }
      const old = held.find((item) => item.id === question.id);
      if (old === undefined) {
        return [...held, question];
      }
      if (old.state !== 'open' && question.state === 'open') {
        return held;
      }
      return held.map((item) => (item.id === question.id ? question : item));
    },
  );
};

/** The question a refused answer carries: the hub's copy, already answered or closed. */
const currentOf = (error: unknown): SessionQuestionView | null => {
  if (!(error instanceof ApiError) || error.status !== 409) {
    return null;
  }
  const { body } = error;
  const current: unknown =
    typeof body === 'object' && body !== null && 'current' in body ? body.current : undefined;
  const parsed = v.safeParse(SessionQuestionViewSchema, current);
  return parsed.success ? parsed.output : null;
};

export interface AnswerInput extends QuestionAnswerBody {
  readonly question: SessionQuestionView;
}

/**
 * Answers a question (POST /questions/:id/answer). The answer is the answered question, swapped in
 * with no refetch. A question no longer open (answered in another tab, or closed because the agent
 * stopped waiting) is refused with the hub's copy, which is swapped in the same way, so the card
 * shows what really happened.
 */
export const useAnswerQuestion = (): UseMutationResult<
  SessionQuestionView,
  ApiError,
  AnswerInput
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ question, picked, text }) =>
      request<SessionQuestionView>('POST', `/questions/${question.id}/answer`, { picked, text }),
    onSuccess: (question) => swapQuestion(client, question),
    onError: (error) => {
      const current = currentOf(error);
      if (current !== null) {
        swapQuestion(client, current);
      }
    },
  });
};
