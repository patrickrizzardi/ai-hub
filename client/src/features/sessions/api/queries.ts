import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import { useSocketKeptQuery } from '@/lib/socketGate';
import { sessionKeys } from './keys';
import { swapSessionView } from './cache';
import type {
  HandoverReceivers,
  SessionTreeEntry,
  SessionView,
  Transcript,
  TranscriptEntry,
} from './types';

/* Every Sessions read and write. Paths follow server/transport/http/sessions.ts. */

/** The sessions the user started, no agent's dispatch and no verifier session among them: the left list. */
export const useSessions = (): UseQueryResult<Array<SessionView>, ApiError> => {
  const request = useRequest();
  const kept = useSocketKeptQuery('inbox');
  return useQuery({
    queryKey: sessionKeys.list,
    queryFn: async () => request('GET', '/sessions?topLevel=true'),
    ...kept,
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

const reachedIndex = (
  after: number | undefined,
  entriesRead: number,
  messages: ReadonlyArray<TranscriptEntry>,
): number => (entriesRead === 0 ? (after ?? -1) + pageSize : (messages.at(-1)?.index ?? 0));

/** The same entry as the server sent it: entries are plain JSON, built in a fixed key order. */
const sameEntry = (a: TranscriptEntry, b: TranscriptEntry): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * What a session's conversation said and did. A transcript only grows, so a re-read appends what
 * follows the last entry held instead of reading the whole conversation again. An index holds only
 * while the server numbers entries the same way, and a server restarted with a new numbering (as
 * when thinking joined the transcript) would answer `after=n` from another place: the re-read asks
 * from one entry earlier, and reads the conversation from the start when the entry back is not
 * the one held. An entry that differs only in form reads as moved too, which costs one full read.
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
      // the entry held last, which the first page must start with
      let resume = messages.at(-1);
      let skipTo: number | undefined = undefined;
      for (;;) {
        const last = messages.at(-1)?.index;
        const after: number | undefined =
          skipTo ?? (resume === undefined || last === undefined ? last : last - 1);
        const page: Transcript = await request<Transcript>(
          'GET',
          `/sessions/${id}/messages?limit=${pageSize}${after === undefined || after < 0 ? '' : `&after=${after}`}`,
        );
        let fresh: Array<TranscriptEntry> = page.messages;
        if (resume !== undefined) {
          const [first, ...rest] = fresh;
          const moved = first === undefined || !sameEntry(first, resume);
          resume = undefined;
          if (moved) {
            messages = [];
            continue;
          }
          fresh = rest;
        }
        messages = [...messages, ...fresh];
        ({ total } = page);
        const reached = reachedIndex(after, fresh.length, messages);
        skipTo = fresh.length === 0 ? reached : undefined;
        if (reached >= page.total - 1) {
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

/**
 * The open sessions the user could hand this one to, newest activity first. Read by the hand-over
 * dialog, which mounts only while it is open, so each opening asks again: who is open changes
 * between them. A 409 (this session cannot be handed over at all) lands in `error` with the reason.
 */
export const useHandoverReceivers = (id: string): UseQueryResult<HandoverReceivers, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: sessionKeys.handoverReceivers(id),
    queryFn: async () => request('GET', `/sessions/${id}/handover-receivers`),
    gcTime: 0,
  });
};

export interface HandOver {
  readonly sessionId: string;
  readonly toSessionId: string;
  readonly note: string;
}

/** Hands a session over; the answer is the session's row, which is swapped into the caches. */
export const useHandOver = (): UseMutationResult<SessionView, ApiError, HandOver> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ sessionId, toSessionId, note }) =>
      request<SessionView>('POST', `/sessions/${sessionId}/handover`, { toSessionId, note }),
    onSuccess: (session) => swapSessionView(client, session),
    // a receiver that closed meanwhile: read the list again so it drops out before a retry
    onError: async (error, { sessionId }) => {
      if (error.status === 409) {
        await client.invalidateQueries({ queryKey: sessionKeys.handoverReceivers(sessionId) });
      }
    },
  });
};

/** Takes a handed-over session back; the answer is the session's row, swapped in as for a hand-over. */
export const useTakeBack = (): UseMutationResult<SessionView, ApiError, string> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (sessionId) =>
      request<SessionView>('DELETE', `/sessions/${sessionId}/handover`),
    onSuccess: (session) => swapSessionView(client, session),
  });
};

/**
 * Asks a session to hand its work off (POST /sessions/:id/hand-off, no body). The answer is the
 * session's own row, still with no `replacedBySessionId`: the successor does not exist yet, and
 * arrives later as the session's pushed row. The answer is swapped into the caches as for a
 * hand-over. A 409 carries the hub's reason, for the owner to read.
 */
export const useRequestHandOff = (): UseMutationResult<SessionView, ApiError, string> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (sessionId) =>
      request<SessionView>('POST', `/sessions/${sessionId}/hand-off`),
    onSuccess: (session) => swapSessionView(client, session),
  });
};

export interface SessionEdit {
  readonly sessionId: string;
  readonly title?: string;
  readonly retired?: boolean;
  readonly agentId?: number;
}

/**
 * Renames a session, sets it aside, or brings it back under a new agent (PATCH /sessions/:id,
 * `agentId` with `retired: false`); the answer is the session's row, swapped into the caches as for
 * a hand-over. A refusal (a blank name, an agent that cannot run the session) lands in `error`.
 */
export const useEditSession = (): UseMutationResult<SessionView, ApiError, SessionEdit> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ sessionId, ...body }) =>
      request<SessionView>('PATCH', `/sessions/${sessionId}`, body),
    onSuccess: (session) => swapSessionView(client, session),
  });
};

/**
 * Pins a session, and every session below it with no pin of its own, to one Claude account
 * (PATCH /sessions/:id/account); null takes the pin off, so it follows the pins above it, its
 * project and the default again. The answer is the session's view, swapped in as for a rename; the
 * sessions below it that moved arrive as pushed rows. A turn already running keeps its account.
 */
export const usePinSessionAccount = (): UseMutationResult<
  SessionView,
  ApiError,
  { readonly sessionId: string; readonly accountId: number | null }
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ sessionId, accountId }) =>
      request<SessionView>('PATCH', `/sessions/${sessionId}/account`, { accountId }),
    onSuccess: (session) => swapSessionView(client, session),
  });
};
