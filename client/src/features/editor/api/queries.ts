import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

import { inBackground } from '@/lib/background';
import type { EditorTicketView, EditorView } from '@shared/validation/Editor';
import type {
  WorktreeChangesView,
  WorktreeCommitResult,
  WorktreeDiscardResult,
  WorktreeOpenPull,
  WorktreePublishView,
  WorktreePullRequestResult,
  WorktreePushResult,
  WorktreeView,
} from '@shared/validation/Worktree';

import { libraryKeys, swapWorktree } from '../../library/api/cache';
import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import type { RestartKind } from '../logic/restart';
import { editorKeys, openAnswer, swapChanges, swapPublish } from './cache';

/*
 * The Editor section's reads and writes (server/transport/http/editor.ts and worktrees.ts). An
 * editor's later states (ready, failed, stopped) arrive as pushed rows (the library socket hands
 * them to editor/api/cache.ts swapEditor); a commit or a discard answers the worktree's changes
 * whole, and a new worktree of the owner's or a removal answers its row, each swapped in with no
 * refetch.
 */

/**
 * How often a project's publish status is read again while the editor shows: the hub answers it
 * from its own repository and nothing pushes it.
 */
export const CHANGES_POLL_MS = 10_000;

/** The user's live worktrees, every project's, newest first; pushed rows keep it current. */
export const useLiveWorktrees = (): UseQueryResult<Array<WorktreeView>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: libraryKeys.liveWorktrees,
    queryFn: async () => request('GET', '/worktrees'),
  });
};

/**
 * The project's editor, opened while `open` holds: the open is idempotent (an editor starting or
 * ready answers as it is, a stopped one starts again), so it is this query's read too, and a
 * reconnect's re-read re-opens nothing that runs. A stopped editor is stale at once, so showing
 * the section again starts it again; a failed one waits for `refetch`, the owner's Try again.
 */
export const useEditorView = (
  projectId: number,
  open: boolean,
): UseQueryResult<EditorView, ApiError> => {
  const request = useRequest();
  const client = useQueryClient();
  return useQuery({
    queryKey: editorKeys.view(projectId),
    queryFn: async () => {
      const sentAt = Date.now();
      const row = await request<EditorView>('POST', `/projects/${projectId}/editor`);
      return openAnswer(client, row, sentAt);
    },
    enabled: open,
    staleTime: (query) => (query.state.data?.state === 'stopped' ? 0 : Infinity),
    refetchOnWindowFocus: false,
    retry: false,
  });
};

/**
 * The url the ready editor's frame loads: its `url` with a one-time sign-in ticket, which the
 * editor's host trades for a cookie of its own and drops from the address. A ticket is good once,
 * so the url is asked for once per launch (`launchUrl`) while the frame is mounted, never again on
 * focus or a reconnect, and forgotten when the frame goes: a frame shown again gets a fresh one.
 * Its key sits outside the library's prefix, so the library socket's re-read after a gap does not
 * reload the frame.
 */
export const useEditorFrameUrl = (
  projectId: number,
  launchUrl: string,
): UseQueryResult<string, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: editorKeys.frameUrl(launchUrl),
    queryFn: async () =>
      (await request<EditorTicketView>('POST', `/projects/${projectId}/editor/ticket`)).url,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
};

/**
 * Asks the hub to restart the project's editor for a changed root: Unlock or Lock one agent
 * worktree (its id), or Attach every worktree made since it started (`worktreeId` null). The hub
 * answers at once with the editor `starting` under a new url, or 200 with the editor as it is when
 * nothing needed a restart; either is swapped in and the ready push follows.
 */
export const useRestartEditor = (
  projectId: number,
): UseMutationResult<EditorView, ApiError, RestartRequest> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ kind, worktreeId }) => {
      const sentAt = Date.now();
      const path =
        kind === 'attach'
          ? `/projects/${projectId}/editor/attach`
          : `/projects/${projectId}/editor/worktrees/${worktreeId}/${kind}`;
      return openAnswer(client, await request<EditorView>('POST', path), sentAt);
    },
    onSuccess: (row) => {
      client.setQueryData<EditorView>(editorKeys.view(row.projectId), row);
    },
  });
};

/** What a restart asks for: unlock or lock one worktree, or attach (worktreeId null). */
export interface RestartRequest {
  readonly kind: RestartKind;
  readonly worktreeId: number | null;
}

/** Stops the project's editor; one already gone (stopped while idle) counts as stopped. */
export const useStopEditor = (projectId: number): UseMutationResult<EditorView, ApiError, void> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async () =>
      request<EditorView>('DELETE', `/projects/${projectId}/editor`).catch((error: ApiError) => {
        if (error.status !== 404) {
          throw error;
        }
        return { projectId, state: 'stopped', reason: null, url: null, roots: [] } as const;
      }),
    onSuccess: (row) => {
      client.setQueryData<EditorView>(editorKeys.view(row.projectId), row);
    },
  });
};

/**
 * A worktree's uncommitted files (the commit and discard dialogs list them with their token), read
 * once and again whenever `changedAt` moves: the live feed's row for the worktree (its
 * `updatedAt`) says its files changed, so nothing polls.
 */
export const useWorktreeChanges = (
  worktreeId: number | null,
  changedAt: string | undefined,
): UseQueryResult<WorktreeChangesView, ApiError> => {
  const request = useRequest();
  const client = useQueryClient();
  const seen = useRef(changedAt);
  useEffect(() => {
    if (seen.current !== changedAt) {
      seen.current = changedAt;
      inBackground(client.invalidateQueries({ queryKey: editorKeys.changes(worktreeId ?? 0) }));
    }
  }, [changedAt, client, worktreeId]);
  return useQuery({
    queryKey: editorKeys.changes(worktreeId ?? 0),
    queryFn: async () => request('GET', `/worktrees/${worktreeId}/changes`),
    enabled: worktreeId !== null,
  });
};

/**
 * Makes a worktree of the owner's own in the project, from `base` (null: the project's default
 * branch); the answered row joins the live list.
 */
export const useCreateOwnerWorktree = (
  projectId: number,
): UseMutationResult<WorktreeView, ApiError, string | null> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (base) =>
      request('POST', `/projects/${projectId}/worktrees`, base === null ? {} : { base }),
    onSuccess: (row) => {
      swapWorktree(client, row);
    },
  });
};

/**
 * Removes a worktree, its folder and its local branch. `lossToken` null asks for a removal that
 * loses nothing; one that holds unsaved work is refused 409 with the token (`lossOf`), and sending
 * that token back removes it only while the work is still exactly that.
 */
/** The key of a worktree removal, so the Editor can tell one is under way (usePendingRemoval). */
const removeWorktreeKey = ['editor', 'removeWorktree'] as const;

/**
 * The worktree whose removal is waiting on the hub, if any. A writable root's removal restarts
 * VS Code first (about 2 s), and the Editor says so while it does (ui-standards "Editor").
 */
export const usePendingRemovalId = (): number | null =>
  useMutationState({
    filters: { mutationKey: removeWorktreeKey, status: 'pending' },
    select: (mutation) => (mutation.state.variables as { worktreeId: number }).worktreeId,
  }).at(-1) ?? null;

export const useRemoveWorktree = (): UseMutationResult<
  WorktreeView,
  ApiError,
  { worktreeId: number; lossToken: string | null }
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationKey: removeWorktreeKey,
    mutationFn: async ({ worktreeId, lossToken }) =>
      request(
        'DELETE',
        `/worktrees/${worktreeId}`,
        lossToken === null ? {} : { acknowledgeLostWork: true, lossToken },
      ),
    onSuccess: (row) => {
      swapWorktree(client, row);
    },
  });
};

/** What a removal's refusal says the worktree holds, with the token to send back; null for any other refusal. */
export const lossOf = (error: ApiError): { token: string; lost: string } | null => {
  const body = error.body as { lossToken?: unknown; lost?: unknown } | undefined;
  return error.status === 409 &&
    typeof body?.lossToken === 'string' &&
    typeof body.lost === 'string'
    ? { token: body.lossToken, lost: body.lost }
    : null;
};

/** A refusal because the changes moved since the owner looked: the list is read again at once. */
const reread =
  (client: ReturnType<typeof useQueryClient>, worktreeId: number) =>
  (error: ApiError): void => {
    if (error.status === 409) {
      inBackground(client.invalidateQueries({ queryKey: editorKeys.changes(worktreeId) }));
    }
  };

/** Commits every change the owner saw, `paths` being that list; refused 409 if it moved. */
export const useCommitChanges = (
  worktreeId: number,
): UseMutationResult<WorktreeCommitResult, ApiError, { message: string; paths: Array<string> }> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (body) => request('POST', `/worktrees/${worktreeId}/commit`, body),
    onSuccess: (result) => {
      swapChanges(client, result.changes);
      // a new commit changes how many are not on GitHub
      inBackground(client.invalidateQueries({ queryKey: editorKeys.publish(worktreeId) }));
    },
    onError: reread(client, worktreeId),
  });
};

/** Throws away exactly the changes `token` names; refused 409 if anything changed since. */
export const useDiscardChanges = (
  worktreeId: number,
): UseMutationResult<WorktreeDiscardResult, ApiError, string> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (token) => request('POST', `/worktrees/${worktreeId}/discard`, { token }),
    onSuccess: (result) => {
      swapChanges(client, result.changes);
    },
    onError: reread(client, worktreeId),
  });
};

/**
 * Where an owner worktree's branch stands against GitHub: how many commits are not there, whether
 * its copy is at HEAD, and the pull request the hub recorded. The hub answers from its own
 * repository and never calls GitHub, so it is read again every CHANGES_POLL_MS while `live`. A
 * project with no GitHub repository answers `github: false`.
 */
export const usePublishStatus = (
  worktreeId: number,
  enabled: boolean,
  live: boolean,
): UseQueryResult<WorktreePublishView, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: editorKeys.publish(worktreeId),
    queryFn: async () => request('GET', `/worktrees/${worktreeId}/publish`),
    enabled,
    refetchInterval: live ? CHANGES_POLL_MS : false,
  });
};

/** Pushes the worktree's branch to GitHub, never forced; the answered status is swapped in. */
export const usePushBranch = (
  worktreeId: number,
): UseMutationResult<WorktreePushResult, ApiError, void> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async () => request('POST', `/worktrees/${worktreeId}/push`),
    onSuccess: (result) => {
      swapPublish(client, result.publish);
    },
  });
};

/** Opens a pull request from the worktree's branch, or answers the one it already has. */
export const useOpenPullRequest = (
  worktreeId: number,
): UseMutationResult<WorktreePullRequestResult, ApiError, WorktreeOpenPull> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (pull) => request('POST', `/worktrees/${worktreeId}/pull-request`, pull),
    onSuccess: (result) => {
      swapPublish(client, result.publish);
    },
  });
};
