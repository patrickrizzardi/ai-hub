import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { inBackground } from '@/lib/background';
import { RowUpdatedMessageSchema } from '@shared/validation/RowUpdated';
import * as v from 'valibot';

import { applyRowUpdated, libraryKeys } from './cache';
import { apiBase, useTransport } from './http';
import type { RowUpdated } from './types';

/** The fields the schema reads as `Date` that arrive as ISO strings. */
const dateFields = new Set(['createdAt', 'updatedAt']);

/**
 * Reads one socket frame as a rowUpdated message, or null for anything else the socket sends.
 * The frame is checked against the shared schema, which declares dates as `Date`; the check runs
 * on a copy with those fields revived, and the message handed back is the frame as it arrived,
 * dates as ISO strings, the same shape as a REST row.
 */
export const readRowUpdated = (data: unknown): RowUpdated | null => {
  if (typeof data !== 'string') {
    return null;
  }
  try {
    const revived: unknown = JSON.parse(data, (key, value: unknown) =>
      dateFields.has(key) && typeof value === 'string' ? new Date(value) : value,
    );
    return v.safeParse(RowUpdatedMessageSchema, revived).success
      ? (JSON.parse(data) as RowUpdated)
      : null;
  } catch {
    return null;
  }
};

/** First retry after a drop, doubling to the cap. */
const retryFrom = 1_000;
const retryCap = 30_000;

const socketUrl = (): string => {
  const { protocol, host } = globalThis.location;
  return `${protocol === 'https:' ? 'wss' : 'ws'}://${host}${apiBase}/ws`;
};

/**
 * Keeps the Library's cache live: each rowUpdated message swaps its fresh row in, and every open
 * that follows a failed or closed attempt re-reads the library over GET, so a message missed while
 * the socket was down (or never up) never leaves the page stale. A first attempt that opens at
 * once re-reads nothing: the page just loaded it.
 */
export const useLibrarySocket = (): void => {
  const { openSocket } = useTransport();
  const client = useQueryClient();

  useEffect(() => {
    if (openSocket === null) {
      return undefined;
    }
    let stopped = false;
    // true once an attempt has failed or closed: the next open may follow a gap in the pushes
    let missedPushes = false;
    let delay = retryFrom;
    let timer: ReturnType<typeof setTimeout> | undefined = undefined;
    let socket: ReturnType<typeof openSocket> | null = null;

    const connect = (): void => {
      socket = openSocket(socketUrl());
      socket.onopen = (): void => {
        delay = retryFrom;
        if (missedPushes) {
          inBackground(client.invalidateQueries({ queryKey: libraryKeys.all }));
          missedPushes = false;
        }
      };
      socket.onmessage = (event): void => {
        const message = readRowUpdated(event.data);
        if (message !== null) {
          inBackground(applyRowUpdated(client, message));
        }
      };
      socket.onclose = (): void => {
        if (!stopped) {
          missedPushes = true;
          timer = setTimeout(connect, delay);
          delay = Math.min(delay * 2, retryCap);
        }
      };
    };
    connect();

    return (): void => {
      stopped = true;
      clearTimeout(timer);
      socket?.close();
    };
  }, [openSocket, client]);
};
