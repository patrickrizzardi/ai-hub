import { useState } from 'react';

import type { SessionTreeEntry } from './api/types';
import type { StartInput } from './api/useSessionSocket';
import { useSessionSocket } from './api/useSessionSocket';
import type { QueuedItem } from './logic/live';
import type { LiveStore } from './logic/liveStore';

const notConnected =
  'The hub is not connected, so nothing was sent. What you wrote is still in the box.';

/** The start panel's one send in flight, and why the last one was refused. */
export interface StartState {
  readonly pending: boolean;
  readonly problem: string | null;
}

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
  /**
   * Pauses the session: its turn carries on to the closing reply, then it holds every new message.
   * There is no reply: its pushed row says `pausing`, then `paused`.
   */
  readonly pause: (sessionId: string) => void;
  /** Resumes a paused or pausing session; its pushed row says `none` again. */
  readonly resume: (sessionId: string) => void;
  /** Where the start panel's send stands. */
  readonly starting: StartState;
  /**
   * Starts a session with `input`. When the hub names it, its first message is shown and
   * `onStarted` gets its id; a refusal lands in `starting.problem`.
   */
  readonly startSession: (input: StartInput, onStarted: (sessionId: string) => void) => void;
}

interface SessionActionsInput {
  readonly store: LiveStore;
  /** The sessions whose live events are followed. */
  readonly follow: ReadonlyArray<string>;
  readonly entries: ReadonlyArray<SessionTreeEntry> | undefined;
}

/**
 * The page's socket and what it does over it: send, stop, force send, pause, resume and starting
 * a session, with the live state updated alongside. A refusal from the server and a send with no connection both show as the
 * `problem`.
 */
export const useSessionActions = ({
  store,
  follow,
  entries,
}: SessionActionsInput): SessionActions => {
  const [problem, setProblem] = useState<string | null>(null);
  const [starting, setStarting] = useState<StartState>({ pending: false, problem: null });
  const socket = useSessionSocket({ store, follow, onRefused: setProblem });
  const busy = (sessionId: string): boolean =>
    (store.get()[sessionId]?.open ?? false) ||
    (entries?.find((entry) => entry.id === sessionId)?.state ?? 'idle') !== 'idle';

  // a paused session takes nothing: what is sent to it waits as a queued bubble even when idle
  const held = (sessionId: string): boolean =>
    (entries?.find((entry) => entry.id === sessionId)?.pause ?? 'none') !== 'none';

  return {
    problem,
    busy,
    starting,
    send: (sessionId, text) => {
      const waiting = busy(sessionId) || held(sessionId);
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
    pause: (sessionId) => {
      if (!socket.send({ type: 'pause', sessionId })) {
        setProblem(notConnected);
      }
    },
    resume: (sessionId) => {
      if (!socket.send({ type: 'resume', sessionId })) {
        setProblem(notConnected);
      }
    },
    startSession: (input, onStarted) => {
      setStarting({ pending: true, problem: null });
      const sent = socket.start(input, {
        onStarted: (sessionId, id) => {
          // the first message starts the session's turn, so it shows as sent, as any send to an
          // idle agent does, and the ack stamps the id the hub gave it
          store.dispatch({
            type: 'sent',
            sessionId,
            text: input.text,
            busy: false,
            at: Date.now(),
          });
          store.dispatch({ type: 'acked', sessionId, id });
          setStarting({ pending: false, problem: null });
          onStarted(sessionId);
        },
        onRefused: (message) => setStarting({ pending: false, problem: message }),
      });
      if (!sent) {
        setStarting({ pending: false, problem: notConnected });
      }
    },
  };
};
