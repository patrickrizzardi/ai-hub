import type { UseQueryResult } from '@tanstack/react-query';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import { sessionKeys } from './cache';
import type { SessionTreeEntry, SessionView, Transcript } from './types';

/* Every Sessions read. Paths follow server/transport/http/sessions.ts. */

/** The sessions the user started, no agent's dispatch among them: the left list. */
export const useSessions = (): UseQueryResult<Array<SessionView>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: sessionKeys.list,
    queryFn: async () => request('GET', '/sessions?topLevel=true'),
  });
};

/** Every session, dispatched ones too: the Running view builds its trees from these rows. */
export const useAllSessions = (): UseQueryResult<Array<SessionView>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: sessionKeys.every,
    queryFn: async () => request('GET', '/sessions'),
  });
};

/** One session by id, for a page opened on a session the top-level list does not hold. */
export const useSession = (id: string | null): UseQueryResult<SessionView, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: sessionKeys.session(id ?? ''),
    queryFn: async () => request('GET', `/sessions/${id}`),
    enabled: id !== null,
  });
};

/** The session and everything below it, the session first, with what each part cost. */
export const useSessionTree = (
  id: string | null,
): UseQueryResult<Array<SessionTreeEntry>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: sessionKeys.tree(id ?? ''),
    queryFn: async () => request('GET', `/sessions/${id}/tree`),
    enabled: id !== null,
  });
};

/**
 * The trees of several sessions at once, under the same keys as `useSessionTree` so the Sessions
 * page and this share one cache, flattened to the entries loaded so far (each carries its cost).
 */
export const useSessionTrees = (ids: ReadonlyArray<string>): ReadonlyArray<SessionTreeEntry> => {
  const request = useRequest();
  return useQueries({
    queries: ids.map((id) => ({
      queryKey: sessionKeys.tree(id),
      queryFn: async () => request<Array<SessionTreeEntry>>('GET', `/sessions/${id}/tree`),
    })),
    combine: (results) => results.flatMap((result) => result.data ?? []),
  });
};

/** The most the transcript route returns in one page. */
const pageSize = 1_000;

/**
 * What a session's conversation said, the words only. A transcript only grows and a message's
 * index never changes, so a re-read asks for what follows the last message held (`after`) and
 * appends it, instead of reading the whole conversation again.
 *
 * While the live copy still holds turns the transcript will contain (`holdsLive`), nothing but
 * the turn's own end re-reads it: a remount or the browser coming back online would append words
 * the live items already show, and they would appear twice. The socket's reconnect clears the live
 * copy and invalidates the query, so the reload after a gap stays authoritative.
 */
export const useTranscript = (
  id: string | null,
  holdsLive: boolean,
): UseQueryResult<Transcript, ApiError> => {
  const request = useRequest();
  const client = useQueryClient();
  return useQuery({
    queryKey: sessionKeys.transcript(id ?? ''),
    queryFn: async () => {
      const held = client.getQueryData<Transcript>(sessionKeys.transcript(id ?? ''));
      let messages = held?.messages ?? [];
      let total = held?.total ?? 0;
      for (;;) {
        const after = messages.at(-1)?.index;
        const page = await request<Transcript>(
          'GET',
          `/sessions/${id}/messages?limit=${pageSize}${after === undefined ? '' : `&after=${after}`}`,
        );
        messages = [...messages, ...page.messages];
        ({ total } = page);
        if (page.messages.length === 0 || (messages.at(-1)?.index ?? 0) >= page.total - 1) {
          return { messages, total };
        }
      }
    },
    enabled: id !== null,
    refetchOnWindowFocus: false,
    refetchOnMount: !holdsLive,
    refetchOnReconnect: !holdsLive,
  });
};
