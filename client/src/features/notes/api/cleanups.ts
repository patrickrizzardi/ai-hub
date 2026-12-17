import type { QueryClient, UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';

import { ApiError, useRequest } from '../../library/api/http';
import { notesKeys } from './cache';
import type { NoteCleanup } from './types';
import { useSocketKeptQuery } from '@/lib/socketGate';

/*
 * The notes cleanups (plan #14, card #239): the proposals waiting on the owner and the decided ones
 * are two lists the hub serves (GET /note-cleanups?status=open|decided), kept current by a
 * `noteCleanup` push. A cleanup still 'started' (the session runs, nothing proposed) is never
 * listed, so the start's own answer, and a push, are what say a session runs: they are held under
 * `startedKey`, by agent and project, until the cleanup becomes a proposal or is decided.
 * The cleanups sit under the notes' key, so one invalidation of `notesKeys.all` reads the notes,
 * the budget overview and the cleanups again.
 */

export const cleanupKeys = {
  /** Both lists, for one read after a gap in the socket. */
  all: ['notes', 'cleanups'] as const,
  open: ['notes', 'cleanups', 'open'] as const,
  decided: ['notes', 'cleanups', 'decided'] as const,
  /** Sessions started or pushed as running; held by the cache, never fetched. */
  started: ['noteCleanupStarted'] as const,
};

/** A running session the owner can open. */
export interface StartedCleanup {
  readonly cleanupId: number;
  readonly sessionId: string;
}

type StartedMap = Readonly<Record<string, StartedCleanup>>;

const startedKeyOf = (agentId: number, projectId: number | null): string =>
  `${agentId}/${projectId ?? 'none'}`;

/** The proposals waiting on the owner, newest first. */
export const useOpenCleanups = (): UseQueryResult<Array<NoteCleanup>, ApiError> => {
  const request = useRequest();
  const kept = useSocketKeptQuery('inbox');
  return useQuery({
    queryKey: cleanupKeys.open,
    queryFn: async () => request('GET', '/note-cleanups?status=open'),
    ...kept,
  });
};

/** The proposals the owner approved or rejected, and the ones an approval refused. */
export const useDecidedCleanups = (): UseQueryResult<Array<NoteCleanup>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: cleanupKeys.decided,
    queryFn: async () => request('GET', '/note-cleanups?status=decided'),
  });
};

const useStartedMap = (): StartedMap => {
  const { data } = useQuery({
    queryKey: cleanupKeys.started,
    queryFn: async () => Promise.resolve<StartedMap>({}),
    initialData: {},
    staleTime: Infinity,
    enabled: false,
  });
  return data;
};

/**
 * The cleanup session running for an agent in a project, if the page knows of one: one started
 * here or pushed, or whose proposal waits in the Inbox. Null is "not known", not "none": pressing
 * Start answers for the hub (`alreadyRunning`).
 */
export const useRunningCleanup = (
  agentId: number,
  projectId: number | null,
): StartedCleanup | null => {
  const started = useStartedMap()[startedKeyOf(agentId, projectId)];
  const open = useOpenCleanups().data?.find(
    (cleanup) => cleanup.agentId === agentId && cleanup.projectId === projectId,
  );
  if (open !== undefined) {
    return { cleanupId: open.id, sessionId: open.sessionId };
  }
  return started ?? null;
};

const withoutCleanup = (
  list: ReadonlyArray<NoteCleanup> | undefined,
  id: number,
): Array<NoteCleanup> | undefined => list?.filter((held) => held.id !== id);

const newestFirst = (a: NoteCleanup, b: NoteCleanup): number =>
  Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || b.id - a.id;

const heldCleanup = (client: QueryClient, id: number): NoteCleanup | undefined =>
  [cleanupKeys.open, cleanupKeys.decided]
    .flatMap((key) => client.getQueryData<Array<NoteCleanup>>(key) ?? [])
    .find((held) => held.id === id);

/** Records, or forgets, the session running for an agent in a project. */
const holdStarted = (
  client: QueryClient,
  cleanup: Pick<NoteCleanup, 'agentId' | 'projectId'>,
  running: StartedCleanup | null,
): void => {
  client.setQueryData<StartedMap>(cleanupKeys.started, (heldMap = {}) => {
    const { [startedKeyOf(cleanup.agentId, cleanup.projectId)]: _gone, ...rest } = heldMap;
    return running === null
      ? rest
      : { ...rest, [startedKeyOf(cleanup.agentId, cleanup.projectId)]: running };
  });
};

/**
 * A cleanup the hub wrote, from a push, a decision's answer or a 409's `current`: it moves to the
 * list its status says (open, or decided), and a started one is held as running. One older than the
 * one held is dropped. A list not loaded stays unloaded: its first read holds the cleanup.
 */
export const applyCleanup = (client: QueryClient, cleanup: NoteCleanup): void => {
  const held = heldCleanup(client, cleanup.id);
  if (held !== undefined && Date.parse(held.updatedAt) > Date.parse(cleanup.updatedAt)) {
    return;
  }
  if (cleanup.status === 'started') {
    holdStarted(client, cleanup, { cleanupId: cleanup.id, sessionId: cleanup.sessionId });
    return;
  }
  holdStarted(client, cleanup, null);
  const [into, outOf] =
    cleanup.status === 'open'
      ? [cleanupKeys.open, cleanupKeys.decided]
      : [cleanupKeys.decided, cleanupKeys.open];
  client.setQueryData<Array<NoteCleanup>>(outOf, (list) => withoutCleanup(list, cleanup.id));
  client.setQueryData<Array<NoteCleanup>>(into, (list) =>
    list === undefined
      ? undefined
      : [...list.filter((other) => other.id !== cleanup.id), cleanup].sort(newestFirst),
  );
};

/** A decision or a start changes what the notes, the budget overview and the cleanups hold. */
const readAgain = (client: QueryClient): void =>
  inBackground(client.invalidateQueries({ queryKey: notesKeys.all }));

export interface CleanupStart {
  readonly agentId: number;
  /** Null: the agent's session with no project. */
  readonly projectId: number | null;
}

export interface CleanupStarted {
  readonly sessionId: string;
  readonly cleanupId: number;
  /** True when one already ran for that agent and project: the answer is its session. */
  readonly alreadyRunning: boolean;
}

/** Starts a cleanup session as the over-budget agent (POST /note-cleanups/start). */
export const useStartCleanup = (): UseMutationResult<CleanupStarted, ApiError, CleanupStart> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (body) => request<CleanupStarted>('POST', '/note-cleanups/start', body),
    onSuccess: (started, { agentId, projectId }) => {
      holdStarted(
        client,
        { agentId, projectId },
        { cleanupId: started.cleanupId, sessionId: started.sessionId },
      );
      readAgain(client);
    },
  });
};

export interface CleanupDecision {
  readonly id: number;
  readonly how: 'approve' | 'reject';
  /** The `proposedAt` of the proposal the owner read: an approval names it, so one the agent replaced since is refused. */
  readonly proposedAt: string | null;
}

const isRefusedCleanup = (value: unknown): value is NoteCleanup =>
  typeof value === 'object' &&
  value !== null &&
  'id' in value &&
  typeof value.id === 'number' &&
  'status' in value &&
  value.status === 'refused' &&
  'staleNoteIds' in value &&
  Array.isArray(value.staleNoteIds) &&
  'updatedAt' in value &&
  typeof value.updatedAt === 'string';

/**
 * The cleanup an approval's 409 carries (`{ error, current }`, status 'refused', the stale notes in
 * `staleNoteIds`); null for any other failure.
 */
export const cleanupRefusal = (error: unknown): NoteCleanup | null => {
  if (!(error instanceof ApiError) || error.status !== 409) {
    return null;
  }
  const body: unknown = error.body;
  return typeof body === 'object' &&
    body !== null &&
    'current' in body &&
    isRefusedCleanup(body.current)
    ? body.current
    : null;
};

/**
 * Approves or rejects a proposal whole (POST /note-cleanups/:id/approve|reject). The answer is the
 * cleanup and replaces what the lists hold; an approval's refusal puts its `current` there the same
 * way. Either way the notes, the overview and the cleanups are read again, since an approval
 * changes notes and a refusal means some changed behind the page.
 */
export const useDecideCleanup = (): UseMutationResult<NoteCleanup, ApiError, CleanupDecision> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, how, proposedAt }) =>
      request<NoteCleanup>(
        'POST',
        `/note-cleanups/${id}/${how}`,
        how === 'approve' ? { proposedAt } : undefined,
      ),
    onSuccess: (cleanup) => applyCleanup(client, cleanup),
    onError: (error) => {
      const current = cleanupRefusal(error);
      if (current !== null) {
        applyCleanup(client, current);
      }
    },
    onSettled: () => readAgain(client),
  });
};

/** Both lists, for a page that shows the proposals together: empty until read, and whether a read failed. */
export const useCleanupLists = (): {
  readonly open: Array<NoteCleanup>;
  readonly decided: Array<NoteCleanup>;
  readonly failed: boolean;
} => {
  const open = useOpenCleanups();
  const decided = useDecidedCleanups();
  return {
    open: open.data ?? [],
    decided: decided.data ?? [],
    failed: open.isError || decided.isError,
  };
};
