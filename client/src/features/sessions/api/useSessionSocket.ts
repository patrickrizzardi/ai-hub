import type { QueryClient } from '@tanstack/react-query';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

import { assertNever } from '@/lib/assertNever';
import { inBackground } from '@/lib/background';
import type { ClientMessage } from '@shared/validation/Socket';
import {
  ClientIdSchema,
  FlowMessageSchema,
  SentMessageSchema,
  SUBSCRIBE_BATCH_MAX,
} from '@shared/validation/Socket';
import * as v from 'valibot';

import type { SessionFile } from '@shared/validation/SessionFile';
import type { SessionImage } from '@shared/validation/SessionImage';

import { applyRowUpdated } from '../../library/api/cache';
import { useReconnectingSocket } from '../../library/api/useReconnectingSocket';
import type { RowUpdated } from '../../library/api/types';
import { readRowUpdated } from '../../library/api/rowUpdated';
import { applyChecklistStep, applyChecklistTask } from '../checklist/api';
import { awaitingFor, clientIdOfSend } from '../logic/liveSends';
import type { LiveStore } from '../logic/liveStore';
import { swapSession } from './cache';
import { sessionKeys, socketKeptSessionReads } from './keys';
import { addFile } from './files';
import { addImage } from './images';
import { swapQuestion } from './questions';
import { swapWalkthrough } from './walkthroughs';
import { swapReaction } from './reactions';
import type { FlowMessage, SessionEvent, Transcript } from './types';

const shellKeptLists: ReadonlySet<unknown> = new Set(
  socketKeptSessionReads.map((queryKey) => queryKey[1]),
);

/** Every session event type; a frame with another `type` is not a session event. */
const eventTypes: ReadonlySet<string> = new Set([
  'thinking',
  'answer',
  'blockSnapshot',
  'context',
  'cost',
  'messageDelivered',
  'rulesInjected',
  'turnNotice',
  'turnEnd',
  'turnInterrupted',
  'toolUse',
  'toolResult',
  'toolTyping',
  'nudge',
  'imageAdded',
  'fileAdded',
  'error',
]);

type Frame =
  | { kind: 'event'; event: SessionEvent }
  | { kind: 'flow'; message: FlowMessage }
  | { kind: 'sent'; sessionId: string; id: string; clientId: string | undefined }
  | {
      kind: 'refused';
      message: string;
      clientId: string | undefined;
      freedImages: ReadonlyArray<string>;
      freedFiles: ReadonlyArray<string>;
    }
  | { kind: 'other'; data: unknown };

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const UNREADABLE_REPLY =
  'The hub answered a message in a way this page could not read, so it is not known whether it was sent. Reload to see what the hub holds.';

const validClientIdOf = (parsed: object): string | undefined => {
  const result = v.safeParse(ClientIdSchema, (parsed as { clientId?: unknown }).clientId);
  return result.success ? result.output : undefined;
};

/**
 * One socket frame. A session event is told apart by its `type` and a string `sessionId`; the
 * contract (Socket.ts, SessionEvent.ts) has no runtime schema for them, and the reducer ignores
 * a field it does not read. A `flow` and a `sent` frame have schemas and are checked against them.
 */
const readFrame = (data: unknown): Frame => {
  if (typeof data !== 'string') {
    return { kind: 'other', data };
  }
  const parsed = parseJson(data);
  if (typeof parsed !== 'object' || parsed === null) {
    return { kind: 'other', data };
  }
  const { type } = parsed as { type?: unknown };
  const { sessionId } = parsed as { sessionId?: unknown };
  if (typeof type === 'string' && eventTypes.has(type) && typeof sessionId === 'string') {
    return { kind: 'event', event: parsed as SessionEvent };
  }
  if (type === 'flow') {
    const flow = v.safeParse(FlowMessageSchema, parsed);
    return flow.success ? { kind: 'flow', message: flow.output } : { kind: 'other', data };
  }
  if (type === 'sent') {
    const ack = v.safeParse(SentMessageSchema, parsed);
    return ack.success
      ? {
          kind: 'sent',
          sessionId: ack.output.sessionId,
          id: ack.output.id,
          clientId: ack.output.clientId,
        }
      : {
          kind: 'refused',
          message: UNREADABLE_REPLY,
          clientId: validClientIdOf(parsed),
          freedImages: [],
          freedFiles: [],
        };
  }
  // an `error` frame has no sessionId: the server refused a message the client sent
  if (type === 'error' && typeof (parsed as { message?: unknown }).message !== 'string') {
    return {
      kind: 'refused',
      message: UNREADABLE_REPLY,
      clientId: validClientIdOf(parsed),
      freedImages: [],
      freedFiles: [],
    };
  }
  if (type === 'error') {
    const { freedImageIds, freedFileIds } = parsed as {
      freedImageIds?: unknown;
      freedFileIds?: unknown;
    };
    const idsOf = (ids: unknown): ReadonlyArray<string> =>
      Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
    return {
      kind: 'refused',
      message: (parsed as { message: string }).message,
      clientId: validClientIdOf(parsed),
      // only uploads the hub says it gave back are free to send again (Socket.ts)
      freedImages: idsOf(freedImageIds),
      freedFiles: idsOf(freedFileIds),
    };
  }
  return { kind: 'other', data };
};

/** The send a refusal belongs to: its session, and those of its images and files the hub gave back. */
export interface RefusedSend {
  readonly sessionId: string;
  readonly images: ReadonlyArray<SessionImage>;
  readonly files: ReadonlyArray<SessionFile>;
}

/** The send the next refusal belongs to: the one it names, else the oldest awaiting a reply. */
const refusedSendOf = (
  store: LiveStore | undefined,
  clientId: string | undefined,
  freed: { readonly images: ReadonlyArray<string>; readonly files: ReadonlyArray<string> },
): RefusedSend | null => {
  const state = store?.get();
  const oldest = state === undefined ? null : awaitingFor(state, clientId);
  const held = oldest === null ? undefined : state?.[oldest.id];
  const key = oldest?.entry.key;
  if (oldest === null || held === undefined || key === undefined) {
    return null;
  }
  const queued = held.queued.find((item) => item.key === key);
  const shown = held.items.find((item) => item.kind === 'user' && item.key === key);
  const images = queued?.images ?? (shown?.kind === 'user' ? shown.images : undefined) ?? [];
  const files = queued?.files ?? (shown?.kind === 'user' ? shown.files : undefined) ?? [];
  return {
    sessionId: oldest.id,
    images: images.filter((image) => freed.images.includes(image.id)),
    files: files.filter((file) => freed.files.includes(file.id)),
  };
};

/** What a send that starts a session needs: who runs it, where, and its first message. */
export interface StartInput {
  readonly agentId: number;
  /** The project it runs in; left out for a session with no project. */
  readonly projectId?: number;
  readonly text: string;
}

/** What happens to a start: the hub names the session it created, or refuses with a reason. */
export interface StartHandlers {
  readonly onStarted: (sessionId: string, messageId: string) => void;
  readonly onRefused: (message: string) => void;
}

export interface SessionSocket {
  /** Sends one client message; false when the socket is not open, so nothing was sent. */
  readonly send: (message: ClientMessage) => boolean;
  /**
   * Sends a send with no sessionId, which creates the session. The reply to it (`sent` naming the
   * new session, or `error`) goes to `handlers`; false when the socket is not open, so nothing was
   * sent. One start is in flight at a time: a second call while one is unanswered throws, since
   * the reply of the first could not be told from the second's.
   */
  readonly start: (input: StartInput, handlers: StartHandlers) => boolean;
  /** Whether a start is still waiting for its reply. */
  readonly startInFlight: () => boolean;
}

interface SessionSocketOptions {
  /** Where session events are folded; a page that follows no session's stream passes none. */
  readonly store?: LiveStore | undefined;
  /** The sessions whose live events the page shows; each is subscribed once per connection. */
  readonly follow: ReadonlyArray<string>;
  /**
   * The server refused a message the page sent; `message` is written to be shown. `send` names the
   * session of the refused send and the images and files the hub gave back, which are free to send
   * again.
   */
  readonly onRefused?: ((message: string, send: RefusedSend | null) => void) | undefined;
  /** The hub answered a send, accepted or refused (the artifact viewer reads its marks again). */
  readonly onAnswered?: (() => void) | undefined;
  /** A hub message went from one session to another (the org chart animates it on its line). */
  readonly onFlow?: ((message: FlowMessage) => void) | undefined;
}

const applyPushedRow = (client: QueryClient, row: RowUpdated): void => {
  if (row.kind === 'task') {
    applyChecklistTask(client, row.row);
  } else if (row.kind === 'taskTodo' || row.kind === 'taskTodoRemoved') {
    applyChecklistStep(client, row.row.taskId);
  }
  if (row.kind === 'session') {
    swapSession(client, row.row);
  } else if (row.kind === 'question') {
    swapQuestion(client, row.row);
  } else if (row.kind === 'reaction') {
    swapReaction(client, row.row);
  } else if (row.kind === 'walkthrough') {
    swapWalkthrough(client, row.row);
  } else {
    inBackground(applyRowUpdated(client, row));
  }
};

/**
 * Keeps the Sessions page live over the user's socket. A rowUpdated session row is swapped into
 * the list and tree caches with no refetch, and a question into its session's questions (library
 * rows go to the Library's cache); a session
 * event is folded into the live store, and an image or file it announces joins its session's images
 * or files; a turn's end re-reads the transcript so the words it
 * wrote come from the server, then settles the live copy. Every open after a gap drops the live
 * state, re-reads over GET and re-subscribes, since events sent while away are not replayed.
 */
export const useSessionSocket = ({
  store,
  follow,
  onRefused,
  onAnswered,
  onFlow,
}: SessionSocketOptions): SessionSocket => {
  const client = useQueryClient();
  const subscribed = useRef(new Set<string>());
  const latestFollow = useRef(follow);
  latestFollow.current = follow;
  // a start has no live state to wait in until the hub names its session, so it waits here
  const pendingStart = useRef<({ order: number; clientId: string } & StartHandlers) | null>(null);

  /**
   * A reply belongs to the start when it carries the start's clientId; one with none is the start's
   * when no send in a session the page tracks was made before it.
   */
  const takeStart = (
    clientId: string | undefined,
  ): ({ order: number; clientId: string } & StartHandlers) | null => {
    const start = pendingStart.current;
    if (start === null) {
      return null;
    }
    if (clientId !== undefined) {
      if (clientId !== start.clientId) {
        return null;
      }
      pendingStart.current = null;
      return start;
    }
    const oldest = store === undefined ? null : awaitingFor(store.get(), undefined);
    if (oldest !== null && oldest.entry.order < start.order) {
      return null;
    }
    pendingStart.current = null;
    return start;
  };

  /** The hub's answer to a send: to the start when that is the oldest send, else to its bubble. */
  const onReply = (frame: Extract<Frame, { kind: 'sent' | 'refused' }>): void => {
    onAnswered?.();
    const start = takeStart(frame.clientId);
    if (frame.kind === 'sent') {
      if (start === null) {
        store?.dispatch({
          type: 'acked',
          sessionId: frame.sessionId,
          id: frame.id,
          ...(frame.clientId === undefined ? {} : { clientId: frame.clientId }),
        });
      } else {
        start.onStarted(frame.sessionId, frame.id);
      }
    } else if (start === null) {
      const send = refusedSendOf(store, frame.clientId, {
        images: frame.freedImages,
        files: frame.freedFiles,
      });
      store?.dispatch({
        type: 'refused',
        message: frame.message,
        at: Date.now(),
        ...(frame.clientId === undefined ? {} : { clientId: frame.clientId }),
      });
      onRefused?.(frame.message, send);
    } else {
      start.onRefused(frame.message);
    }
  };

  const connection = useReconnectingSocket({
    onFrame: (data) => {
      const frame = readFrame(data);
      switch (frame.kind) {
        case 'event': {
          const { event } = frame;
          if (event.type === 'imageAdded') {
            addImage(client, event.image);
          }
          if (event.type === 'fileAdded') {
            addFile(client, event.file);
          }
          if (store === undefined) {
            return;
          }
          const state = store.dispatch({ type: 'event', event, at: Date.now() });
          if (event.type === 'turnEnd' || event.type === 'error') {
            const live = state[event.sessionId];
            inBackground(settle(event.sessionId, live?.turn ?? 0, live?.generation ?? 0));
          }
          return;
        }
        case 'flow':
          onFlow?.(frame.message);
          return;
        case 'sent':
        case 'refused':
          onReply(frame);
          return;
        case 'other': {
          const row = readRowUpdated(frame.data);
          if (row === null) {
            return;
          }
          applyPushedRow(client, row);
          return;
        }
        default:
          assertNever(frame);
      }
    },
    onOpen: ({ reconnected }) => {
      subscribed.current.clear();
      const lost = pendingStart.current;
      if (lost !== null) {
        // the reply went with the old connection: the session may exist, and the list will show it
        pendingStart.current = null;
        lost.onRefused(
          'The connection dropped before the hub answered, so it is not known whether the session started. Look for it in the list before you try again. What you wrote is still in the box.',
        );
      }
      store?.dispatch({ type: 'reset' });
      inBackground(
        client.invalidateQueries({
          queryKey: sessionKeys.all,
          ...(reconnected
            ? {}
            : { predicate: ({ queryKey }): boolean => !shellKeptLists.has(queryKey[1]) }),
        }),
      );
      subscribeAll();
    },
  });

  /**
   * Subscribes to every followed session not yet subscribed on this connection, in frames of at
   * most SUBSCRIBE_BATCH_MAX ids, so a big tree costs a few of the connection's rate-limited
   * messages rather than one per session. A frame the socket did not take leaves its ids for the
   * next open.
   */
  const subscribeAll = (): void => {
    const fresh = [...new Set(latestFollow.current)].filter((id) => !subscribed.current.has(id));
    for (let from = 0; from < fresh.length; from += SUBSCRIBE_BATCH_MAX) {
      const sessionIds = fresh.slice(from, from + SUBSCRIBE_BATCH_MAX);
      const message: ClientMessage = { type: 'subscribe', sessionIds };
      if (!connection.send(JSON.stringify(message))) {
        return;
      }
      for (const id of sessionIds) {
        subscribed.current.add(id);
      }
    }
  };

  /**
   * The turn is over and the server has stored its words: read them, then drop the live copy.
   * A transcript nobody has loaded has nothing to refresh; its first read holds everything.
   */
  const settle = async (sessionId: string, through: number, generation: number): Promise<void> => {
    const key = sessionKeys.transcript(sessionId);
    if (client.getQueryData<Transcript>(key) !== undefined) {
      await client.refetchQueries({ queryKey: key, type: 'all' });
      if (client.getQueryState(key)?.status === 'error') {
        // the words are not here yet: keep the live copy rather than lose the turn from view
        return;
      }
    }
    store?.dispatch({
      type: 'settle',
      sessionId,
      through,
      generation,
      total: client.getQueryData<Transcript>(key)?.total ?? Number.POSITIVE_INFINITY,
    });
  };

  useEffect(subscribeAll, [follow]);

  return {
    send: (message) => connection.send(JSON.stringify(message)),
    startInFlight: () => pendingStart.current !== null,
    start: (input, handlers) => {
      if (pendingStart.current !== null) {
        throw new Error('A start is already waiting for its reply');
      }
      const order = store?.nextOrder() ?? 0;
      const clientId = clientIdOfSend(order);
      const message: ClientMessage = { type: 'send', clientId, ...input };
      if (!connection.send(JSON.stringify(message))) {
        return false;
      }
      pendingStart.current = { order, clientId, ...handlers };
      return true;
    },
  };
};
