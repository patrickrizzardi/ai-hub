import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

import { assertNever } from '@/lib/assertNever';
import { inBackground } from '@/lib/background';
import type { ClientMessage } from '@shared/validation/Socket';
import { FlowMessageSchema, SentMessageSchema } from '@shared/validation/Socket';
import * as v from 'valibot';

import { applyRowUpdated } from '../../library/api/cache';
import { useReconnectingSocket } from '../../library/api/useReconnectingSocket';
import { readRowUpdated } from '../../library/api/rowUpdated';
import type { LiveStore } from '../logic/liveStore';
import { sessionKeys, swapSession } from './cache';
import type { FlowMessage, SessionEvent, Transcript } from './types';

/** Every session event type; a frame with another `type` is not a session event. */
const eventTypes: ReadonlySet<string> = new Set([
  'thinking',
  'answer',
  'context',
  'cost',
  'messageDelivered',
  'rulesInjected',
  'turnNotice',
  'turnEnd',
  'turnInterrupted',
  'nudge',
  'error',
]);

type Frame =
  | { kind: 'event'; event: SessionEvent }
  | { kind: 'flow'; message: FlowMessage }
  | { kind: 'sent'; sessionId: string; id: string }
  | { kind: 'refused'; message: string }
  | { kind: 'other'; data: unknown };

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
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
      ? { kind: 'sent', sessionId: ack.output.sessionId, id: ack.output.id }
      : { kind: 'other', data };
  }
  // an `error` frame has no sessionId: the server refused a message the client sent
  if (type === 'error' && typeof (parsed as { message?: unknown }).message === 'string') {
    return { kind: 'refused', message: (parsed as { message: string }).message };
  }
  return { kind: 'other', data };
};

export interface SessionSocket {
  /** Sends one client message; false when the socket is not open, so nothing was sent. */
  readonly send: (message: ClientMessage) => boolean;
}

interface SessionSocketOptions {
  /** Where session events are folded; a page that follows no session's stream passes none. */
  readonly store?: LiveStore | undefined;
  /** The sessions whose live events the page shows; each is subscribed once per connection. */
  readonly follow: ReadonlyArray<string>;
  /** The server refused a message the page sent; `message` is written to be shown. */
  readonly onRefused?: ((message: string) => void) | undefined;
  /** A hub message went from one session to another (the org chart animates it on its line). */
  readonly onFlow?: ((message: FlowMessage) => void) | undefined;
}

/**
 * Keeps the Sessions page live over the user's socket. A rowUpdated session row is swapped into
 * the list and tree caches with no refetch (library rows go to the Library's cache); a session
 * event is folded into the live store; a turn's end re-reads the transcript so the words it
 * wrote come from the server, then settles the live copy. Every open after a gap drops the live
 * state, re-reads over GET and re-subscribes, since events sent while away are not replayed.
 */
export const useSessionSocket = ({
  store,
  follow,
  onRefused,
  onFlow,
}: SessionSocketOptions): SessionSocket => {
  const client = useQueryClient();
  const subscribed = useRef(new Set<string>());
  const latestFollow = useRef(follow);
  latestFollow.current = follow;

  const connection = useReconnectingSocket({
    onFrame: (data) => {
      const frame = readFrame(data);
      switch (frame.kind) {
        case 'event': {
          const { event } = frame;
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
          store?.dispatch({ type: 'flow', message: frame.message, at: Date.now() });
          onFlow?.(frame.message);
          return;
        case 'sent':
          store?.dispatch({ type: 'acked', sessionId: frame.sessionId, id: frame.id });
          return;
        case 'refused':
          store?.dispatch({ type: 'refused', message: frame.message, at: Date.now() });
          onRefused?.(frame.message);
          return;
        case 'other': {
          const row = readRowUpdated(frame.data);
          if (row === null) {
            return;
          }
          if (row.kind === 'session') {
            swapSession(client, row.row);
          } else {
            inBackground(applyRowUpdated(client, row));
          }
          return;
        }
        default:
          assertNever(frame);
      }
    },
    onOpen: (afterGap) => {
      subscribed.current.clear();
      if (afterGap) {
        store?.dispatch({ type: 'reset' });
        inBackground(client.invalidateQueries({ queryKey: sessionKeys.all }));
      }
      subscribeAll();
    },
  });

  const subscribeAll = (): void => {
    for (const id of latestFollow.current) {
      if (
        !subscribed.current.has(id) &&
        connection.send(JSON.stringify({ type: 'subscribe', sessionId: id }))
      ) {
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
  };
};
