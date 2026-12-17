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

/** A socket that dropped or never opened: which consecutive try this is, and when the next starts. */
export interface SocketRetry {
  /** 1 for the first retry after a drop; counts up while sockets keep failing, and starts over once one has stayed open. */
  readonly attempt: number;
  /** Epoch ms of the scheduled retry. */
  readonly at: number;
}

const closed: Pick<SocketConnection, 'send'> = { send: (): boolean => false };

/**
 * The user's socket, kept open: a drop is retried with a doubling delay up to 30 s, which starts
 * again from 1 s only once a socket has stayed open for 30 s, so a socket closed right after it
 * opens backs off as one that never opened does. Each open, the first too, calls onOpen, which says whether it follows a drop. A close
 * that may mean the sign-in ended calls the transport's onSessionLost, and the gate unmounts the
 * socket when nobody is signed in, so a signed-out browser never keeps retrying. The latest
 * handlers are always the ones called, so a page can pass fresh closures every render without
 * reopening the socket.
 */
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
    let stopped = false;
    let delay = retryFrom;
    // consecutive tries since a socket last stayed open
    let attempt = 0;
    // when the current socket opened; null while it has not
    let openedAt: number | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined = undefined;
    // a retry is scheduled and no socket is trying: the only time reconnectNow may start one
    let waiting = false;
    let dropped = false;
    let socket: ReturnType<typeof openSocket> | null = null;

    const connect = (): void => {
      waiting = false;
      const current = openSocket(socketUrl());
      socket = current;
      current.onopen = (): void => {
        openedAt = Date.now();
        open.current = {
          send: (frame): boolean => {
            // a half-open socket (closing, or dropped without a close event yet) swallows a frame
            if (current.readyState !== WebSocket.OPEN) {
              return false;
            }
            current.send(frame);
            return true;
          },
        };
        latest.current.onOpen({ reconnected: dropped });
      };
      current.onmessage = (event): void => latest.current.onFrame(event.data);
      current.onclose = (event): void => {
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
        dropped = true;
        if (openedAt !== null && Date.now() - openedAt >= stableOpen) {
          delay = retryFrom;
          attempt = 0;
        }
        openedAt = null;
        attempt += 1;
        waiting = true;
        timer = setTimeout(connect, delay);
        latest.current.onDrop?.({ attempt, at: Date.now() + delay });
        delay = Math.min(delay * 2, retryCap);
      };
    };
    reconnect.current = (): void => {
      if (waiting && !stopped) {
        clearTimeout(timer);
        connect();
      }
    };
    connect();

    return (): void => {
      stopped = true;
      open.current = closed;
      reconnect.current = (): void => undefined;
      clearTimeout(timer);
      socket?.close();
    };
  }, [openSocket, enabled]);

  const connection = useRef<SocketConnection>({
    send: (frame): boolean => open.current.send(frame),
    reconnectNow: (): void => reconnect.current(),
  });
  return connection.current;
};
