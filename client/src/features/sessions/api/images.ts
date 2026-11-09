import type { QueryClient, UseQueryResult } from '@tanstack/react-query';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';

import type { SessionImage, SessionImageList } from '@shared/validation/SessionImage';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import { withImage } from '../logic/viewer';
import { sessionKeys } from './cache';

/**
 * Every image of a session, oldest first: the gallery's and the viewer's source. Read on load and
 * again after every reconnect (the socket invalidates every session key), with each `imageAdded`
 * between reads put in by `addImage`.
 */
export const useSessionImages = (
  sessionId: string,
): UseQueryResult<ReadonlyArray<SessionImage>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: sessionKeys.images(sessionId),
    queryFn: async () => {
      const { images } = await request<SessionImageList>('GET', `/sessions/${sessionId}/images`);
      return images;
    },
    refetchOnWindowFocus: false,
  });
};

/** Puts an image an event announced into its session's list, when that list has been read. */
export const addImage = (client: QueryClient, image: SessionImage): void => {
  client.setQueryData<ReadonlyArray<SessionImage>>(sessionKeys.images(image.sessionId), (held) =>
    held === undefined ? undefined : withImage(held, image),
  );
};

/*
 * Which of a session's images the user has opened, for the cyan edge on the header's Images
 * button. Kept in this browser only: it is a convenience, and storage that is missing or refused
 * only means the edge shows again.
 */

const seenKey = (sessionId: string): string => `hub.seenImages.${sessionId}`;
const seenListeners = new Set<() => void>();
const seenCache = new Map<string, ReadonlySet<string>>();

const readSeen = (sessionId: string): ReadonlySet<string> => {
  const cached = seenCache.get(sessionId);
  if (cached !== undefined) {
    return cached;
  }
  let ids: ReadonlySet<string> = new Set();
  try {
    const raw = window.localStorage.getItem(seenKey(sessionId));
    const parsed: unknown = raw === null ? [] : JSON.parse(raw);
    if (Array.isArray(parsed)) {
      ids = new Set(parsed.filter((id): id is string => typeof id === 'string'));
    }
  } catch {
    // nothing remembered
  }
  seenCache.set(sessionId, ids);
  return ids;
};

const subscribeSeen = (listener: () => void): (() => void) => {
  seenListeners.add(listener);
  return () => seenListeners.delete(listener);
};

/** The ids of the session's images the user has opened, and the way to mark more. */
export const useSeenImages = (
  sessionId: string,
): readonly [ReadonlySet<string>, (ids: ReadonlyArray<string>) => void] => {
  const seen = useSyncExternalStore(subscribeSeen, () => readSeen(sessionId));
  const mark = useCallback(
    (ids: ReadonlyArray<string>) => {
      const held = readSeen(sessionId);
      if (ids.every((id) => held.has(id))) {
        return;
      }
      const next = new Set([...held, ...ids]);
      seenCache.set(sessionId, next);
      try {
        window.localStorage.setItem(seenKey(sessionId), JSON.stringify([...next]));
      } catch {
        // kept for this page only
      }
      seenListeners.forEach((notify) => notify());
    },
    [sessionId],
  );
  return [seen, mark];
};
