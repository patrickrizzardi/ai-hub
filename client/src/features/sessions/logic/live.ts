import { assertNever } from '@/lib/assertNever';

import type { FlowMessage, SessionEvent } from '../api/types';

/*
 * What a session streams over the socket, folded into what the page shows between two reloads of
 * the transcript. The transcript route returns the words only and cannot be asked mid-turn for
 * what is being written, so everything live (thinking, the answer being written, notices, a
 * message waiting to be delivered) is kept here and dropped once the transcript holds it
 * (`settle`). Pure: the socket and the page's sends feed it actions, it never reads a clock.
 */

export interface LiveContext {
  readonly used: number;
  readonly max: number;
  readonly percent: number;
}

/** Streamed text of a turn that did not finish: stopped by a cancel or error, or discarded by an interrupt. */
export type CutState = 'stopped' | 'discarded';

export type LiveItem =
  | {
      kind: 'user';
      key: string;
      turn: number;
      text: string;
      at: number;
      /** The turn ended in an error, which stores nothing: the message never reached the agent. */
      undelivered?: boolean;
      anchor?: number;
    }
  | {
      kind: 'thinking';
      key: string;
      turn: number;
      block: number;
      text: string;
      startedAt: number;
      endedAt: number;
    }
  | {
      kind: 'answer';
      key: string;
      turn: number;
      block: number;
      text: string;
      at: number;
      cut: CutState | null;
      /** The transcript length when the turn was settled: the item sits before message `anchor`. */
      anchor?: number;
    }
  | {
      kind: 'notice';
      key: string;
      turn: number;
      tone: 'warn' | 'info';
      text: string;
      /** Not in the transcript, so it outlives `settle`. */
      keep: boolean;
      at: number;
      anchor?: number;
    }
  | { kind: 'dispatch'; key: string; turn: number; childId: string; at: number };

/** A message you sent into a running turn, not yet handed to the agent. */
export interface QueuedItem {
  readonly key: string;
  readonly text: string;
  readonly at: number;
  /** Stop and send was confirmed for it: the interrupt that delivers it is on its way. */
  readonly interrupting: boolean;
}

export interface LiveSession {
  /** Turns ended so far (a turnEnd or an error each ends one). */
  readonly turn: number;
  /** A turn is running: events came in since the last terminal one, or a message started one. */
  readonly open: boolean;
  readonly openedAt: number | null;
  /** What the agent last did, for its step line. */
  readonly activity: 'thinking' | 'writing' | null;
  readonly items: ReadonlyArray<LiveItem>;
  readonly queued: ReadonlyArray<QueuedItem>;
  readonly context: LiveContext | null;
  readonly totalUsd: number | null;
  readonly seq: number;
  /**
   * Resets so far. A settle belongs to the generation it started in: after a reset the turn
   * counter restarts, and an older settle's `through` would drop the new turn's items.
   */
  readonly generation: number;
}

export type LiveState = Readonly<Record<string, LiveSession>>;

export const emptyLive: LiveSession = {
  turn: 0,
  open: false,
  openedAt: null,
  activity: null,
  items: [],
  queued: [],
  context: null,
  totalUsd: null,
  seq: 0,
  generation: 0,
};

export type LiveAction =
  | { type: 'event'; event: SessionEvent; at: number }
  | { type: 'flow'; message: FlowMessage; at: number }
  /** The user sent `text`; `busy` is whether the agent was already working on something. */
  | { type: 'sent'; sessionId: string; text: string; busy: boolean; at: number }
  | { type: 'stopAndSend'; sessionId: string; key: string }
  /** The user stopped the turn: messages still waiting for it are dropped with it. */
  | { type: 'cancelled'; sessionId: string; at: number }
  /** The transcript now holds turns before `through`; `total` is its length. */
  | {
      type: 'settle';
      sessionId: string;
      through: number;
      total: number;
      /** The session's `generation` when the settle started; a settle from before a reset is ignored. */
      generation: number;
    }
  | { type: 'reset' };

const plural = (count: number): string => (count === 1 ? 'message' : 'messages');

/** Adds an item with the next key. */
const withItem = (s: LiveSession, make: (key: string, turn: number) => LiveItem): LiveSession => ({
  ...s,
  seq: s.seq + 1,
  items: [...s.items, make(`live-${s.seq}`, s.turn)],
});

const running = (s: LiveSession, at: number): LiveSession =>
  s.open ? s : { ...s, open: true, openedAt: at };

/** Appends `text` to the block `block` of this turn, or starts that block. */
const streamed = (
  s: LiveSession,
  { kind, block, text }: { kind: 'thinking' | 'answer'; block: number; text: string },
  at: number,
): LiveSession => {
  const held = s.items.find(
    (item) =>
      (item.kind === 'thinking' || item.kind === 'answer') &&
      item.kind === kind &&
      item.turn === s.turn &&
      item.block === block,
  );
  if (held?.kind === 'thinking') {
    const grown = { ...held, text: held.text + text, endedAt: at };
    return { ...s, items: s.items.map((item) => (item === held ? grown : item)) };
  }
  if (held?.kind === 'answer') {
    const grown = { ...held, text: held.text + text };
    return { ...s, items: s.items.map((item) => (item === held ? grown : item)) };
  }
  return kind === 'thinking'
    ? withItem(s, (key, turn) => ({
        kind: 'thinking',
        key,
        turn,
        block,
        text,
        startedAt: at,
        endedAt: at,
      }))
    : withItem(s, (key, turn) => ({
        kind: 'answer',
        key,
        turn,
        block,
        text,
        at,
        cut: null,
      }));
};

interface Notice {
  readonly tone: 'warn' | 'info';
  readonly text: string;
  /** Not in the transcript, so it outlives `settle`. */
  readonly keep: boolean;
}

const notice = (s: LiveSession, { tone, text, keep }: Notice, at: number): LiveSession =>
  withItem(s, (key, turn) => ({ kind: 'notice', key, turn, tone, text, keep, at }));

/** The turn is over: its streamed text becomes `cut` when it never reached the transcript. */
const ended = (s: LiveSession, cut: CutState | null): LiveSession => ({
  ...s,
  turn: s.turn + 1,
  open: false,
  openedAt: null,
  activity: null,
  items:
    cut === null
      ? s.items
      : s.items.map((item) =>
          item.kind === 'answer' && item.turn === s.turn ? { ...item, cut } : item,
        ),
});

/** The turn failed and stored nothing: the messages it was handed never reached the agent. */
const undelivered = (s: LiveSession): LiveSession => ({
  ...s,
  items: s.items.map((item) =>
    item.kind === 'user' && item.turn === s.turn ? { ...item, undelivered: true } : item,
  ),
});

/** Drops the queue with a notice: those messages will never reach the agent. */
const dropQueue = (s: LiveSession, why: string, at: number): LiveSession => {
  if (s.queued.length === 0) {
    return s;
  }
  const dropped = notice(
    s,
    {
      tone: 'warn',
      text: `${s.queued.length} ${plural(s.queued.length)} you sent ${s.queued.length === 1 ? 'was' : 'were'} not delivered: ${why}`,
      keep: true,
    },
    at,
  );
  return { ...dropped, queued: [] };
};

const nudgeLabels = { run: 'Run-time nudge', context: 'Context nudge' } as const;

const onEvent = (s: LiveSession, event: SessionEvent, at: number): LiveSession => {
  switch (event.type) {
    case 'thinking':
      return {
        ...streamed(running(s, at), { kind: 'thinking', block: event.block, text: event.text }, at),
        activity: 'thinking',
      };
    case 'answer':
      return {
        ...streamed(running(s, at), { kind: 'answer', block: event.block, text: event.text }, at),
        activity: 'writing',
      };
    case 'context':
      return { ...s, context: { used: event.used, max: event.max, percent: event.percent } };
    case 'cost':
      return { ...s, totalUsd: event.totalUsd };
    case 'messageDelivered': {
      // The socket's `send` has no answer carrying the message's id, so the oldest waiting message
      // is the one delivered: the hub hands them over in the order they were sent. A delivery with
      // nothing waiting is a hub message (a report, an answer), which the transcript shows.
      const [first, ...rest] = s.queued;
      if (first === undefined) {
        return running(s, at);
      }
      return withItem({ ...running(s, at), queued: rest }, (key, turn) => ({
        kind: 'user',
        key,
        turn,
        text: first.text,
        at,
      }));
    }
    case 'rulesInjected':
      return event.rules.length === 0
        ? s
        : notice(
            s,
            {
              tone: 'info',
              text: `Rules added to ${event.delivery === 'midTurn' ? 'the message sent mid-turn' : 'the message'}: ${event.rules.map((rule) => rule.name).join(', ')}`,
              keep: false,
            },
            at,
          );
    case 'turnNotice':
      return notice(
        s,
        { tone: event.kind === 'cacheMiss' ? 'info' : 'warn', text: event.message, keep: true },
        at,
      );
    case 'nudge':
      return notice(
        s,
        { tone: 'info', text: `${nudgeLabels[event.kind]}: ${event.text}`, keep: false },
        at,
      );
    case 'turnEnd': {
      const marked = event.isError
        ? notice(s, { tone: 'warn', text: 'The turn ended with an error.', keep: true }, at)
        : s;
      return ended(marked, event.cancelled ? 'stopped' : null);
    }
    case 'turnInterrupted': {
      // the stopped turn ended just before this event: what it had streamed is discarded
      const discarded: LiveSession = {
        ...s,
        items: s.items.map((item) =>
          item.kind === 'answer' && item.turn === s.turn - 1 ? { ...item, cut: 'discarded' } : item,
        ),
      };
      return notice(
        discarded,
        {
          tone: 'info',
          text: 'Step interrupted. Text the agent was still writing is discarded; it never saw it.',
          keep: false,
        },
        at,
      );
    }
    case 'error':
      return ended(
        dropQueue(
          notice(undelivered(s), { tone: 'warn', text: event.message, keep: true }, at),
          'the turn failed',
          at,
        ),
        'stopped',
      );
    default:
      return s;
  }
};

/** A dispatch's text travelling down a delegate line is where its card belongs in the chat. */
const onFlow = (s: LiveSession, message: FlowMessage, at: number): LiveSession =>
  message.what === 'message' &&
  message.line === 'delegate' &&
  !s.items.some((item) => item.kind === 'dispatch' && item.childId === message.toSessionId)
    ? withItem(s, (key, turn) => ({
        kind: 'dispatch',
        key,
        turn,
        childId: message.toSessionId,
        at,
      }))
    : s;

/** What `settle` keeps of an ended turn: text and notices the transcript will never hold. */
const survivesSettle = (item: LiveItem): boolean =>
  (item.kind === 'answer' && item.cut !== null) ||
  (item.kind === 'notice' && item.keep) ||
  (item.kind === 'user' && item.undelivered === true);

/** Whether `settle` has something to drop: a turn is open, or items the transcript will hold. */
export const awaitsSettle = (s: LiveSession): boolean =>
  s.open || s.items.some((item) => !survivesSettle(item));

const reduceOne = (s: LiveSession, action: LiveAction): LiveSession => {
  switch (action.type) {
    case 'event':
      return onEvent(s, action.event, action.at);
    case 'flow':
      return onFlow(s, action.message, action.at);
    case 'reset':
      return s;
    case 'sent':
      return action.busy || s.open
        ? {
            ...s,
            seq: s.seq + 1,
            queued: [
              ...s.queued,
              { key: `live-${s.seq}`, text: action.text, at: action.at, interrupting: false },
            ],
          }
        : withItem(running(s, action.at), (key, turn) => ({
            kind: 'user',
            key,
            turn,
            text: action.text,
            at: action.at,
          }));
    case 'stopAndSend':
      return {
        ...s,
        queued: s.queued.map((item) =>
          item.key === action.key ? { ...item, interrupting: true } : item,
        ),
      };
    case 'cancelled':
      return dropQueue(s, 'the turn was stopped first', action.at);
    case 'settle':
      if (action.generation !== s.generation) {
        return s;
      }
      return {
        ...s,
        items: s.items
          .filter((item) => item.turn >= action.through || survivesSettle(item))
          .map((item) =>
            item.turn < action.through &&
            (item.kind === 'answer' || item.kind === 'notice' || item.kind === 'user') &&
            item.anchor === undefined
              ? { ...item, anchor: action.total }
              : item,
          ),
      };
    default:
      return assertNever(action);
  }
};

const sessionOf = (action: LiveAction): string | null => {
  switch (action.type) {
    case 'event':
      return action.event.sessionId;
    case 'flow':
      return action.message.fromSessionId;
    case 'reset':
      return null;
    case 'sent':
    case 'stopAndSend':
    case 'cancelled':
    case 'settle':
      return action.sessionId;
    default:
      return assertNever(action);
  }
};

export const liveReducer = (state: LiveState, action: LiveAction): LiveState => {
  if (action.type === 'reset') {
    // every session's items go, but its generation is kept and bumped so a settle already in flight can tell
    return Object.fromEntries(
      Object.entries(state).map(([key, s]) => [
        key,
        { ...emptyLive, generation: s.generation + 1 },
      ]),
    );
  }
  const id = sessionOf(action);
  if (id === null) {
    return state;
  }
  return { ...state, [id]: reduceOne(state[id] ?? emptyLive, action) };
};
