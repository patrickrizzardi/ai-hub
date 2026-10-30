import { useEffect, useRef } from 'react';

import { apiBase, useTransport } from './http';

/** First retry after a drop, doubling to the cap. */
const retryFrom = 1_000;
const retryCap = 30_000;

const socketUrl = (): string => {
  const { protocol, host } = globalThis.location;
  return `${protocol === 'https:' ? 'wss' : 'ws'}://${host}${apiBase}/ws`;
};

export interface SocketHandlers {
  /** One text frame from the server. */
  readonly onFrame: (data: unknown) => void;
  /**
   * The socket is open. `afterGap` is true when an earlier attempt failed or closed first, so
   * pushes may have been missed and the page must re-read what it shows over GET. A first attempt
   * that opens at once reports false: the page just loaded.
   */
  readonly onOpen: (afterGap: boolean) => void;
}

export interface SocketConnection {
  /** Sends one frame; false when the socket is not open, so nothing was sent. */
  readonly send: (frame: string) => boolean;
}

const closed: SocketConnection = { send: (): boolean => false };

/**
 * The user's socket, kept open: a drop is retried with a doubling delay up to 30 s. Each open
 * reports whether it follows a gap. The latest handlers are always the ones called, so a page can
 * pass fresh closures every render without reopening the socket.
 */
export const useReconnectingSocket = (handlers: SocketHandlers): SocketConnection => {
  const { openSocket } = useTransport();
  const latest = useRef(handlers);
  latest.current = handlers;
  const open = useRef<SocketConnection>(closed);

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
      const attempt = openSocket(socketUrl());
      socket = attempt;
      attempt.onopen = (): void => {
        delay = retryFrom;
        open.current = {
          send: (frame): boolean => {
            // a half-open socket (closing, or dropped without a close event yet) swallows a frame
            if (attempt.readyState !== WebSocket.OPEN) {
              return false;
            }
            attempt.send(frame);
            return true;
          },
        };
        const gap = missedPushes;
        missedPushes = false;
        latest.current.onOpen(gap);
      };
      attempt.onmessage = (event): void => latest.current.onFrame(event.data);
      attempt.onclose = (): void => {
        // a socket the effect already closed says so late, after its replacement may have opened
        if (stopped) {
          return;
        }
        open.current = closed;
        missedPushes = true;
        timer = setTimeout(connect, delay);
        delay = Math.min(delay * 2, retryCap);
      };
    };
    connect();

    return (): void => {
      stopped = true;
      open.current = closed;
      clearTimeout(timer);
      socket?.close();
    };
  }, [openSocket]);

  const connection = useRef<SocketConnection>({
    send: (frame): boolean => open.current.send(frame),
  });
  return connection.current;
};
