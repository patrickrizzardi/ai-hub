import { useEffect, useRef } from 'react';

import { useTransport } from './http';
import type { SocketRetry } from './socketPool';
import { poolFor } from './socketPool';

export type { SocketRetry } from './socketPool';

export interface SocketHandlers {
  /** One text frame from the server. */
  readonly onFrame: (data: unknown) => void;
  /**
   * The socket is open: `reconnected` is false for the first open of this hook and true for every
   * open after a drop. A page re-reads what it shows over GET after a reconnect, since a push may
   * have been missed while the socket was down. A page that loaded its lists over GET a moment
   * before the first open has nothing to re-read, so it skips the first open.
   */
  readonly onOpen: (opening: { readonly reconnected: boolean }) => void;
  /** The socket closed, or an attempt failed, and the next try is scheduled. */
  readonly onDrop?: (retry: SocketRetry) => void;
  /** False keeps the socket shut (nothing opens, and an open one closes); left out, it is on. */
  readonly enabled?: boolean;
}

export interface SocketConnection {
  /** Sends one frame; false when the socket is not open, so nothing was sent. */
  readonly send: (frame: string) => boolean;
  /**
   * Tries again now instead of at the scheduled time: nothing when the socket is open or the hook
   * is off, otherwise the waiting retry is cancelled and a new attempt starts at once.
   */
  readonly reconnectNow: () => void;
}

const closed: Pick<SocketConnection, 'send'> = { send: (): boolean => false };

export const useReconnectingSocket = (handlers: SocketHandlers): SocketConnection => {
  const { openSocket, onSessionLost } = useTransport();
  const latest = useRef(handlers);
  latest.current = handlers;
  const latestSessionLost = useRef(onSessionLost);
  latestSessionLost.current = onSessionLost;
  const open = useRef<Pick<SocketConnection, 'send'>>(closed);
  const reconnect = useRef<() => void>(() => undefined);
  const enabled = handlers.enabled ?? true;

  useEffect(() => {
    if (openSocket === null || !enabled) {
      return undefined;
    }
    const subscription = poolFor(openSocket).subscribe(
      {
        onFrame: (data) => {
          latest.current.onFrame(data);
        },
        onOpen: (opening) => {
          latest.current.onOpen(opening);
        },
        onDrop: (retry) => {
          latest.current.onDrop?.(retry);
        },
      },
      () => latestSessionLost.current?.(),
    );
    open.current = { send: subscription.send };
    reconnect.current = subscription.reconnectNow;
    return (): void => {
      open.current = closed;
      reconnect.current = (): void => undefined;
      subscription.unsubscribe();
    };
  }, [openSocket, enabled]);

  const connection = useRef<SocketConnection>({
    send: (frame): boolean => open.current.send(frame),
    reconnectNow: (): void => reconnect.current(),
  });
  return connection.current;
};
