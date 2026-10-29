import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { inBackground } from '@/lib/background';

import { applyRowUpdated, libraryKeys } from './cache';
import { apiBase, useTransport } from './http';
import type { RowUpdated } from './types';

const rowKinds = new Set(['agent', 'rule', 'runbook', 'role', 'project']);

/** Reads one socket frame as a rowUpdated message, or null for anything else the socket sends. */
export const readRowUpdated = (data: unknown): RowUpdated | null => {
  if (typeof data !== 'string') {
    return null;
  }
  try {
    // a frame is untrusted until checked: only its shape is read here
    const message = JSON.parse(data) as { type?: unknown; kind?: unknown; row?: unknown };
    const isRowUpdated =
      message.type === 'rowUpdated' &&
      typeof message.kind === 'string' &&
      rowKinds.has(message.kind) &&
      typeof message.row === 'object' &&
      message.row !== null;
    return isRowUpdated ? (message as RowUpdated) : null;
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
 * Keeps the Library's cache live: each rowUpdated message swaps its fresh row in, and every
 * reconnect re-reads the library over GET, so a message missed while the socket was down never
 * leaves the page stale. The first connect re-reads nothing: the page just loaded it.
 */
export const useLibrarySocket = (): void => {
  const { openSocket } = useTransport();
  const client = useQueryClient();

  useEffect(() => {
    if (openSocket === null) {
      return undefined;
    }
    let stopped = false;
    let connectedBefore = false;
    let delay = retryFrom;
    let timer: ReturnType<typeof setTimeout> | undefined = undefined;
    let socket: ReturnType<typeof openSocket> | null = null;

    const connect = (): void => {
      socket = openSocket(socketUrl());
      socket.onopen = (): void => {
        delay = retryFrom;
        if (connectedBefore) {
          inBackground(client.invalidateQueries({ queryKey: libraryKeys.all }));
        }
        connectedBefore = true;
      };
      socket.onmessage = (event): void => {
        const message = readRowUpdated(event.data);
        if (message !== null) {
          inBackground(applyRowUpdated(client, message));
        }
      };
      socket.onclose = (): void => {
        if (!stopped) {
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
