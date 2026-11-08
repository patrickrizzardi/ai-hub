import { useEffect, useRef } from 'react';

import { apiBase, useTransport } from './http';

/** First retry after a drop, doubling to the cap. */
const retryFrom = 1_000;
const retryCap = 30_000;
/**
 * How long a socket must stay open before its close retries from `retryFrom` again. One the hub
 * closes as soon as it opens (a refusal, a rate limit) keeps doubling instead, so it backs off to
 * the cap rather than reconnecting, and re-reading the page, every second.
 */
const stableOpen = 30_000;
/** The close code the hub ends a socket with when its sign-in session is over (RFC 6455 policy). */
const sessionEnded = 1008;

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
 * The user's socket, kept open: a drop is retried with a doubling delay up to 30 s, which starts
 * again from 1 s only once a socket has stayed open for 30 s, so a socket closed right after it
 * opens backs off as one that never opened does. Each open
 * reports whether it follows a gap. A close that may mean the sign-in ended calls the transport's
 * onSessionLost, and the gate unmounts the socket when nobody is signed in, so a signed-out browser
 * never keeps retrying. The latest handlers are always the ones called, so a page can
 * pass fresh closures every render without reopening the socket.
 */
export const useReconnectingSocket = (handlers: SocketHandlers): SocketConnection => {
  const { openSocket, onSessionLost } = useTransport();
  const latest = useRef(handlers);
  latest.current = handlers;
  const latestSessionLost = useRef(onSessionLost);
  latestSessionLost.current = onSessionLost;
  const open = useRef<SocketConnection>(closed);

  useEffect(() => {
    if (openSocket === null) {
      return undefined;
    }
    let stopped = false;
    // true once an attempt has failed or closed: the next open may follow a gap in the pushes
    let missedPushes = false;
    let delay = retryFrom;
    // when the current socket opened; null while it has not
    let openedAt: number | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined = undefined;
    let socket: ReturnType<typeof openSocket> | null = null;

    const connect = (): void => {
      const attempt = openSocket(socketUrl());
      socket = attempt;
      attempt.onopen = (): void => {
        openedAt = Date.now();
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
      attempt.onclose = (event): void => {
        // a socket the effect already closed says so late, after its replacement may have opened
        if (stopped) {
          return;
        }
        // 1008 is the hub ending a signed-out session's socket; a socket that never opened may be
        // an upgrade refused with 401, which a browser cannot tell from a network failure. Either
        // way the hub is asked who is signed in, and a signed-out answer unmounts every socket.
        if (event.code === sessionEnded || openedAt === null) {
          latestSessionLost.current?.();
        }
        open.current = closed;
        missedPushes = true;
        if (openedAt !== null && Date.now() - openedAt >= stableOpen) {
          delay = retryFrom;
        }
        openedAt = null;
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
