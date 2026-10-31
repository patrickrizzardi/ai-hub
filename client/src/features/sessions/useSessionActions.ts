import { useState } from 'react';

import type { SessionTreeEntry } from './api/types';
import { useSessionSocket } from './api/useSessionSocket';
import type { QueuedItem } from './logic/live';
import type { LiveStore } from './logic/liveStore';

const notConnected =
  'The hub is not connected, so nothing was sent. What you wrote is still in the box.';

export interface SessionActions {
  /** What went wrong with the last send, in words to show; null when nothing did. */
  readonly problem: string | null;
  /** Whether the agent is working: a turn is open, or its row says a run is. */
  readonly busy: (sessionId: string) => boolean;
  /** Sends `text`; false when the socket was down, so the caller keeps the draft. */
  readonly send: (sessionId: string, text: string) => boolean;
  /**
   * Force send for a queued message: an interrupt with no text, which stops the step and carries
   * every queued message to the agent once. The message is already with the server, so its text is
   * not sent again.
   */
  readonly forceSend: (sessionId: string, item: QueuedItem) => void;
  /** Cancels the session's running turn. */
  readonly stop: (sessionId: string) => void;
}

interface SessionActionsInput {
  readonly store: LiveStore;
  /** The sessions whose live events are followed. */
  readonly follow: ReadonlyArray<string>;
  readonly entries: ReadonlyArray<SessionTreeEntry> | undefined;
}

/**
 * The page's socket and what it does over it: send, stop, and force send, with the live state
 * updated alongside. A refusal from the server and a send with no connection both show as the
 * `problem`.
 */
export const useSessionActions = ({
  store,
  follow,
  entries,
}: SessionActionsInput): SessionActions => {
  const [problem, setProblem] = useState<string | null>(null);
  const socket = useSessionSocket({ store, follow, onRefused: setProblem });
  const busy = (sessionId: string): boolean =>
    (store.get()[sessionId]?.open ?? false) ||
    (entries?.find((entry) => entry.id === sessionId)?.state ?? 'idle') !== 'idle';

  return {
    problem,
    busy,
    send: (sessionId, text) => {
      const waiting = busy(sessionId);
      if (!socket.send({ type: 'send', sessionId, text })) {
        setProblem(notConnected);
        return false;
      }
      setProblem(null);
      store.dispatch({ type: 'sent', sessionId, text, busy: waiting, at: Date.now() });
      return true;
    },
    forceSend: (sessionId, item) => {
      if (socket.send({ type: 'send', sessionId, interrupt: true })) {
        store.dispatch({ type: 'forceSend', sessionId, key: item.key });
      } else {
        setProblem(notConnected);
      }
    },
    stop: (sessionId) => {
      if (socket.send({ type: 'cancel', sessionId })) {
        store.dispatch({ type: 'cancelled', sessionId, at: Date.now() });
      } else {
        setProblem(notConnected);
      }
    },
  };
};
