import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import * as v from 'valibot';

import { inBackground } from '@/lib/background';
import type { LiveWorkSnapshot } from '@shared/validation/LiveWork';
import {
  CollisionsMessageSchema,
  LiveWatchingMessageSchema,
  PresenceMessageSchema,
  WorktreeLiveRowUpdatedSchema,
} from '@shared/validation/LiveWork';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import type { SocketRetry } from '../../library/api/useReconnectingSocket';
import { useReconnectingSocket } from '../../library/api/useReconnectingSocket';
import { addPresence, swapCollisions, swapWorktreeLive } from '../logic/liveWork';

/*
 * The Editor's live work feed (shared/validation/LiveWork.ts): the project's snapshot over GET,
 * kept current by the pushes of its own socket. The socket is asked to watch the project, and the
 * snapshot is read only once the hub says it is watching, so a change between the read and the
 * watch cannot be missed; every reconnect reads it again, since an event can be missed and the
 * snapshot is the truth.
 */

export const liveWorkKeys = {
  project: (projectId: number) => ['liveWork', projectId] as const,
};

/**
 * `loading`: nothing has arrived yet. `live`: watching, with the snapshot read. `paused`: the feed
 * dropped (or the snapshot could not be read), so what shows is the last known.
 */
export type FeedStatus = 'loading' | 'live' | 'paused';

export interface LiveWorkFeed {
  readonly status: FeedStatus;
  /** The last snapshot as patched by the pushes; null before the first read. */
  readonly data: LiveWorkSnapshot | null;
  /** Epoch ms of the last read or push; null before any. */
  readonly lastUpdateAt: number | null;
  /** While the feed is paused: the next try, when the socket is what failed. */
  readonly retry: SocketRetry | null;
  /** Tries again at once: the socket now, and the snapshot when that is what failed. */
  readonly reconnect: () => void;
}

const readFrame = (data: unknown): unknown => {
  if (typeof data !== 'string') {
    return null;
  }
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
};

/**
 * Follows the project's live work while `enabled`. O(1) per push: each event patches the cached
 * snapshot; a push for another project is ignored.
 */
export const useLiveWork = (projectId: number, enabled: boolean): LiveWorkFeed => {
  const request = useRequest();
  const client = useQueryClient();
  const key = liveWorkKeys.project(projectId);
  const snapshot = useQuery<LiveWorkSnapshot, ApiError>({
    queryKey: key,
    queryFn: async () => request('GET', `/projects/${projectId}/live`),
    // read by hand, once the hub says it watches: never on mount, focus or a timer
    enabled: false,
    retry: false,
  });
  const [watching, setWatching] = useState(false);
  // a read or a watch has succeeded since the section last showed
  const [arrived, setArrived] = useState(false);
  const [dropped, setDropped] = useState(false);
  const [retry, setRetry] = useState<SocketRetry | null>(null);
  const [lastUpdateAt, setLastUpdateAt] = useState<number | null>(null);
  const { refetch } = snapshot;

  const connection = useReconnectingSocket({
    enabled,
    onOpen: () => {
      setRetry(null);
      connection.send(JSON.stringify({ type: 'liveWatch', projectId }));
    },
    onDrop: (next) => {
      setWatching(false);
      setDropped(true);
      setRetry(next);
    },
    onFrame: (data) => {
      const frame = readFrame(data);
      const watched = v.safeParse(LiveWatchingMessageSchema, frame);
      if (watched.success) {
        if (watched.output.projectId === projectId) {
          setWatching(true);
          inBackground(
            refetch().then((result) => {
              if (result.isSuccess) {
                setArrived(true);
                setDropped(false);
                setLastUpdateAt(Date.now());
              }
            }),
          );
        }
        return;
      }
      const patch = (change: (held: LiveWorkSnapshot) => LiveWorkSnapshot): void => {
        client.setQueryData<LiveWorkSnapshot>(key, (held) =>
          held === undefined ? undefined : change(held),
        );
        setLastUpdateAt(Date.now());
      };
      const presence = v.safeParse(PresenceMessageSchema, frame);
      if (presence.success) {
        patch((held) => addPresence(held, presence.output.entry));
        return;
      }
      const row = v.safeParse(WorktreeLiveRowUpdatedSchema, frame);
      if (row.success) {
        if (row.output.row.projectId === projectId) {
          patch((held) => swapWorktreeLive(held, row.output.row));
        }
        return;
      }
      const collisions = v.safeParse(CollisionsMessageSchema, frame);
      if (collisions.success && collisions.output.projectId === projectId) {
        patch((held) => swapCollisions(held, collisions.output.collisions));
      }
    },
  });

  // a section left starts the next visit over: nothing has arrived until the hub watches again
  useEffect(() => {
    if (!enabled) {
      setWatching(false);
      setArrived(false);
      setDropped(false);
      setRetry(null);
    }
  }, [enabled]);

  const data = snapshot.data ?? null;
  let status: FeedStatus = 'loading';
  if (arrived && watching && data !== null && !snapshot.isError) {
    status = 'live';
  } else if (dropped || snapshot.isError || (arrived && !watching)) {
    status = 'paused';
  }
  return {
    status,
    data,
    lastUpdateAt,
    retry: status === 'paused' ? retry : null,
    reconnect: () => {
      connection.reconnectNow();
      if (snapshot.isError && watching) {
        inBackground(refetch());
      }
    },
  };
};
