import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useRef } from 'react';
import * as v from 'valibot';

import { inBackground } from '@/lib/background';
import type {
  ControlRequest,
  ControlResult,
  ControlsPreview,
  ControlsScope,
  ControlVerb,
} from '@shared/validation/AgentControls';
import { ControlsPreviewSchema } from '@shared/validation/AgentControls';
import type { PauseAllState } from '@shared/validation/PauseAll';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import { useReconnectingSocket } from '../../library/api/useReconnectingSocket';
import { pauseAllKey } from '../../pauseAll/api/pauseAll';

/*
 * The owner's Pause, Stop, Kill and Resume (server/transport/http/agentControls.ts and pauseAll.ts;
 * shared/validation/AgentControls.ts has the shapes). A per-agent verb answers a ControlResult and
 * acts on that agent and every agent below it; an "all" verb answers the fresh PauseAllState, which
 * the bar reads. The live dialogs read ControlsPreview: once over GET, then pushed over the socket
 * after a `controlsWatch`.
 */

export interface AgentControlInput {
  readonly sessionId: string;
  /** Stop and Kill only: sessions whose running tool call finishes first. */
  readonly request?: ControlRequest;
}

/** Pause, Stop, Kill or Resume of one agent and those below it. */
export const useAgentControl = (
  verb: ControlVerb | 'resume',
): UseMutationResult<ControlResult, ApiError, AgentControlInput> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ sessionId, request: body }) =>
      request<ControlResult>(
        'POST',
        `/agent-controls/${sessionId}/${verb}`,
        verb === 'stop' || verb === 'kill' ? (body ?? {}) : undefined,
      ),
    // the session's own row is pushed; the bar's counts and the rows' waiting chips ride the state
    onSettled: async () => client.invalidateQueries({ queryKey: pauseAllKey }),
  });
};

/** Pause all, Stop all, Kill all or Resume all; Stop and Kill take the let-finish list. */
export const useAllControl = (
  verb: ControlVerb | 'resume',
): UseMutationResult<PauseAllState, ApiError, ControlRequest | undefined> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (body) =>
      request<PauseAllState>(
        'POST',
        `/pause-all/${verb}`,
        verb === 'stop' || verb === 'kill' ? (body ?? {}) : undefined,
      ),
    onSuccess: (state) => client.setQueryData<PauseAllState>(pauseAllKey, state),
    // a hold that could not interrupt every run cleanly answers an error: show what the server holds
    onError: async () => client.invalidateQueries({ queryKey: pauseAllKey }),
  });
};

const scopeKey = (scope: ControlsScope): ReadonlyArray<string> =>
  scope.kind === 'all' ? ['all'] : ['agent', scope.sessionId];

const previewKey = (scope: ControlsScope): ReadonlyArray<unknown> => [
  'controlsPreview',
  ...scopeKey(scope),
];

/** What the dialog holds of the live data: the preview and when it arrived, for the server's clock offset. */
export interface WatchedPreview {
  readonly preview: ControlsPreview;
  /** Local time (ms) when this preview arrived: its `at` minus this is the clock offset. */
  readonly receivedAt: number;
}

export interface ControlsWatch {
  readonly watched: WatchedPreview | undefined;
  readonly query: UseQueryResult<ControlsPreview>;
}

const readPreview = (data: unknown): ControlsPreview | null => {
  if (typeof data !== 'string') return null;
  try {
    const frame: unknown = JSON.parse(data);
    if (typeof frame !== 'object' || frame === null) return null;
    if ((frame as { type?: unknown }).type !== 'controlsPreview') return null;
    const parsed = v.safeParse(ControlsPreviewSchema, (frame as { preview?: unknown }).preview);
    return parsed.success ? parsed.output : null;
  } catch {
    return null;
  }
};

/**
 * Follows one target set while a dialog is open: the first state over GET, then a fresh preview
 * pushed by the server on every change (at most every 200 ms). The watch is named by the scope and
 * shares the page's socket with the other scopes' watches; it ends, by a `controlsUnwatch`, when the
 * last hook watching that scope unmounts; after a reconnect the state is read over GET again. A later
 * push replaces anything the GET gave.
 */
const watchersOfScope = new Map<string, number>();

export const useControlsWatch = (scope: ControlsScope): ControlsWatch => {
  const request = useRequest();
  const client = useQueryClient();
  const key = previewKey(scope);
  const watchName = scopeKey(scope).join('|');
  const receivedAt = useRef(Date.now());
  const query = useQuery({
    queryKey: key,
    queryFn: async () => {
      const path =
        scope.kind === 'all'
          ? '/agent-controls/preview'
          : `/agent-controls/preview?sessionId=${scope.sessionId}`;
      const preview = await request<ControlsPreview>('GET', path);
      receivedAt.current = Date.now();
      return preview;
    },
    gcTime: 0,
    staleTime: Infinity,
  });
  const connection = useReconnectingSocket({
    onFrame: (data) => {
      const preview = readPreview(data);
      if (preview !== null && scopeKey(preview.scope).join() === scopeKey(scope).join()) {
        receivedAt.current = Date.now();
        client.setQueryData<ControlsPreview>(key, preview);
      }
    },
    onOpen: () => {
      connection.send(JSON.stringify({ type: 'controlsWatch', scope, scopeKey: watchName }));
      inBackground(client.invalidateQueries({ queryKey: key }));
    },
  });
  useLayoutEffect(() => {
    watchersOfScope.set(watchName, (watchersOfScope.get(watchName) ?? 0) + 1);
    connection.send(JSON.stringify({ type: 'controlsWatch', scope, scopeKey: watchName }));
    return (): void => {
      const remaining = (watchersOfScope.get(watchName) ?? 1) - 1;
      if (remaining > 0) {
        watchersOfScope.set(watchName, remaining);
        return;
      }
      watchersOfScope.delete(watchName);
      connection.send(JSON.stringify({ type: 'controlsUnwatch', scopeKey: watchName }));
    };
  }, [watchName, connection]);
  return {
    query,
    watched:
      query.data === undefined
        ? undefined
        : { preview: query.data, receivedAt: receivedAt.current },
  };
};
