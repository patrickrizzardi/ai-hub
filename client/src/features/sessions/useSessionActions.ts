import { useEffect, useRef, useState } from 'react';

import type { StuckOn } from '@shared/validation/Walkthrough';

import type { SessionTreeEntry } from './api/types';
import type { StartInput } from './api/useSessionSocket';
import { useSessionSocket } from './api/useSessionSocket';
import type { QueuedItem } from './logic/live';
import { clientIdOfSend } from './logic/liveSends';
import type { LiveStore } from './logic/liveStore';
import type { Sendable } from './logic/upload';

/** No images and no files: what a send with no attachments carries. */
const nothing: Sendable = { images: [], files: [] };

const idleStart: StartState = { pending: false, problem: null };

const stillStarting =
  'The session you started before has not been confirmed yet. Try again in a moment.';

const notConnected =
  'The hub is not connected, so nothing was sent. What you wrote is still in the box.';

/** Where the hub takes unsent marks from on a send: every frame of one artifact. */
export interface MarkSource {
  readonly artifactId: string;
}

export interface MarksSend extends MarkSource {
  readonly shownWithNoText?: string;
}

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
  /**
   * Sends `text` with `attached` (finished image and file uploads) attached; false when the socket
   * was down, so the caller keeps the draft and its attachments. With `marksFrom` the hub follows
   * the artifact's chat chain, and appends the unsent marks of every frame of that artifact,
   * grouped by frame label, to the message.
   */
  readonly send: (
    sessionId: string,
    text: string,
    attached: Sendable | undefined,
    marksFrom?: MarksSend,
  ) => boolean;
  /**
   * Force send for a queued message: an interrupt with no text, which stops the step and carries
   * every queued message to the agent once. The message is already with the server, so its text is
   * not sent again.
   */
  readonly forceSend: (sessionId: string, item: QueuedItem) => void;
  readonly sendStuck: (
    sessionId: string,
    stuck: { readonly on: StuckOn; readonly shown: string },
    text: string,
    attached: Sendable | undefined,
  ) => boolean;
  /** Cancels the session's running turn. */
  readonly stop: (sessionId: string) => void;
  /** Where the start panel's send stands. */
  readonly starting: StartState;
  /**
   * Starts a session with `input` from the open draft. When the hub names it, its first message is
   * shown, and `onStarted` gets its id if that draft is still the open one; a refusal lands in
   * `starting.problem` of that draft only. The session exists either way.
   */
  readonly startSession: (input: StartInput, onStarted: (sessionId: string) => void) => void;
  /**
   * Images and files refused sends gave back to a session, waiting for its box; empty when none
   * wait. Read them with `takeReturned`, which hands them over once.
   */
  readonly returned: (sessionId: string) => Sendable;
  /**
   * Hands over the uploads waiting for a session's box and forgets them, so a box that mounts again
   * never gets them twice.
   */
  readonly takeReturned: (sessionId: string) => Sendable;
}

interface SessionActionsInput {
  readonly store: LiveStore;
  /** The sessions whose live events are followed. */
  readonly follow: ReadonlyArray<string>;
  readonly entries: ReadonlyArray<SessionTreeEntry> | undefined;
  /**
   * The draft whose start panel is open, or null. A start belongs to the draft that made it: its
   * pending state and refusal show only on that draft, and its ack opens the session only while
   * that draft is still the open one.
   */
  readonly draftId: number | null;
  /** Called when the hub answers a send, accepted or refused. */
  readonly onAnswered?: () => void;
}

/**
 * The page's socket and what it does over it: send, stop, force send and starting
 * a session, with the live state updated alongside. A refusal from the server and a send with no connection both show as the
 * `problem`.
 */
export const useSessionActions = ({
  store,
  follow,
  entries,
  draftId,
  onAnswered,
}: SessionActionsInput): SessionActions => {
  const [problem, setProblem] = useState<string | null>(null);
  const [start, setStart] = useState<(StartState & { readonly owner: number }) | null>(null);
  // the draft open when the hub answers, which may not be the one that asked
  const openDraft = useRef(draftId);
  useEffect(() => {
    openDraft.current = draftId;
  }, [draftId]);
  // a draft's own start only: another draft, or none, starts from nothing pending
  const starting: StartState =
    start !== null && start.owner === draftId
      ? { pending: start.pending, problem: start.problem }
      : idleStart;
  // uploads refused sends gave back, by session, until a box takes them; the page's owner holds them
  // so a box mounting again cannot replay them, and the tick re-renders the box that should
  const returned = useRef<Readonly<Record<string, Sendable>>>({});
  const [, setReturnedTick] = useState(0);
  const socket = useSessionSocket({
    store,
    follow,
    onAnswered,
    onRefused: (message, send) => {
      setProblem(message);
      if (send !== null && send.images.length + send.files.length > 0) {
        const held = returned.current[send.sessionId] ?? nothing;
        returned.current = {
          ...returned.current,
          [send.sessionId]: {
            images: [...held.images, ...send.images],
            files: [...held.files, ...send.files],
          },
        };
        setReturnedTick((tick) => tick + 1);
      }
    },
  });
  const busy = (sessionId: string): boolean =>
    (store.get()[sessionId]?.open ?? false) ||
    (entries?.find((entry) => entry.id === sessionId)?.state ?? 'idle') !== 'idle';

  // a paused session takes nothing: what is sent to it waits as a queued bubble even when idle
  const held = (sessionId: string): boolean =>
    (entries?.find((entry) => entry.id === sessionId)?.pause ?? 'none') !== 'none';

  const deliver = ({
    sessionId,
    text,
    shown,
    attached,
    extra,
  }: {
    readonly sessionId: string;
    readonly text: string;
    readonly shown: string;
    readonly attached: Sendable | undefined;
    readonly extra: Readonly<Record<string, unknown>>;
  }): boolean => {
    const { images, files } = attached ?? nothing;
    const waiting = busy(sessionId) || held(sessionId);
    const imageIds = images.map((image) => image.id);
    const fileIds = files.map((file) => file.id);
    const frame = {
      ...(imageIds.length === 0 ? {} : { imageIds }),
      ...(fileIds.length === 0 ? {} : { fileIds }),
      ...extra,
    };
    const order = store.nextOrder();
    const clientId = clientIdOfSend(order);
    if (!socket.send({ type: 'send', sessionId, text, clientId, ...frame })) {
      setProblem(notConnected);
      return false;
    }
    setProblem(null);
    store.dispatch({
      type: 'sent',
      sessionId,
      text: shown,
      ...(images.length === 0 ? {} : { images }),
      ...(files.length === 0 ? {} : { files }),
      busy: waiting,
      at: Date.now(),
      order,
      clientId,
    });
    return true;
  };

  return {
    problem,
    returned: (sessionId) => returned.current[sessionId] ?? nothing,
    takeReturned: (sessionId) => {
      const back = returned.current[sessionId] ?? nothing;
      returned.current = Object.fromEntries(
        Object.entries(returned.current).filter(([id]) => id !== sessionId),
      );
      return back;
    },
    busy,
    starting,
    send: (sessionId, text, attached, marksFrom) => {
      const { shownWithNoText = '', ...source } = marksFrom ?? {};
      return deliver({
        sessionId,
        text,
        shown: text === '' ? shownWithNoText : text,
        attached,
        extra: source,
      });
    },
    sendStuck: (sessionId, stuck, text, attached) =>
      deliver({
        sessionId,
        text,
        shown: text === '' ? stuck.shown : text,
        attached,
        extra: { walkthroughStuck: stuck.on },
      }),
    forceSend: (sessionId, item) => {
      const clientId = clientIdOfSend(store.nextOrder());
      if (socket.send({ type: 'send', sessionId, interrupt: true, clientId })) {
        store.dispatch({ type: 'forceSend', sessionId, key: item.key, clientId });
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
    startSession: (input, onStarted) => {
      if (draftId === null) {
        return;
      }
      const owner = draftId;
      if (socket.startInFlight()) {
        // an earlier draft's start has not been answered, and its reply could not be told apart
        setStart({ owner, pending: false, problem: stillStarting });
        return;
      }
      setStart({ owner, pending: true, problem: null });
      const sent = socket.start(input, {
        onStarted: (sessionId, id) => {
          const order = store.nextOrder();
          const clientId = clientIdOfSend(order);
          // the first message starts the session's turn, so it shows as sent, as any send to an
          // idle agent does, and the ack stamps the id the hub gave it
          store.dispatch({
            type: 'sent',
            sessionId,
            text: input.text,
            busy: false,
            at: Date.now(),
            order,
            clientId,
          });
          store.dispatch({ type: 'acked', sessionId, id, clientId });
          setStart({ owner, pending: false, problem: null });
          if (openDraft.current === owner) {
            onStarted(sessionId);
          }
        },
        onRefused: (message) => setStart({ owner, pending: false, problem: message }),
      });
      if (!sent) {
        setStart({ owner, pending: false, problem: notConnected });
      }
    },
  };
};
