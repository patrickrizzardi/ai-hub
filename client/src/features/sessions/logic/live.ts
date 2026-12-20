import type { SessionFile } from '@shared/validation/SessionFile';
import type { SessionImage } from '@shared/validation/SessionImage';

import { assertNever } from '@/lib/assertNever';

import type { SessionEvent } from '../api/types';
import type { CutState, LiveContext, LiveItem, QueuedItem } from './liveItems';
import { deliveredMessageKey } from './messageKey';
import type { ToolOutcome } from './tools';
import { parseStart } from './tools';

export type { CutState, LiveContext, LiveItem, QueuedItem } from './liveItems';

/*
 * What a session streams over the socket, folded into what the page shows between two reloads of
 * the transcript. The transcript route holds a turn's words, tool calls and thinking as the CLI
 * stores them (each entry as it is written) and cannot be asked for what is being written right
 * now, so everything live (thinking, the answer being written, notices, a message waiting to be
 * delivered) is kept here and dropped once the turn has ended and the transcript holds it
 * (`settle`): the stored copy then stands in for the live one, so neither shows twice. Pure: the socket and the page's sends feed it actions, it never reads a clock.
 */

export interface LiveSession {
  /** Turns ended so far (a turnEnd or an error each ends one). */
  readonly turn: number;
  /** A turn is running: events came in since the last terminal one, or a message started one. */
  readonly open: boolean;
  readonly openedAt: number | null;
  /**
   * When the last event streamed for this session arrived (the action's `at`), whatever it was; null
   * until one has since this page subscribed or last reset. It shows how long the agent has been
   * quiet, which a run's start time cannot.
   */
  readonly lastEventAt: number | null;
  /** What the agent last did, for its step line. */
  readonly activity: 'thinking' | 'writing' | null;
  readonly items: ReadonlyArray<LiveItem>;
  readonly queued: ReadonlyArray<QueuedItem>;
  /**
   * Tool results seen, by call id, with the turn each arrived in. A result is kept even when its
   * call is not held here (it came from the transcript, or a reconnect dropped the live copy), so
   * the page's merge of the two sources can resolve that call.
   */
  readonly results: Readonly<
    Record<string, { readonly turn: number; readonly outcome: ToolOutcome }>
  >;
  /**
   * Sends with text still waiting for the server's `sent` ack (or `error`), oldest first. Replies
   * come back in send order, so the head is the send the next ack belongs to. `key` is the
   * message's bubble, `at` when it was sent, `order` its place among every send of the page (the
   * store's counter, which replies are paired by, never a clock), `opened` whether the send started the turn locally
   * (the agent was idle), which a refusal has to undo.
   */
  readonly awaiting: ReadonlyArray<{
    readonly key: string;
    readonly at: number;
    readonly order: number;
    readonly opened: boolean;
  }>;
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
  lastEventAt: null,
  activity: null,
  items: [],
  queued: [],
  results: {},
  awaiting: [],
  context: null,
  totalUsd: null,
  seq: 0,
  generation: 0,
};

export type LiveAction =
  | { type: 'event'; event: SessionEvent; at: number }
  /**
   * The user sent `text`; `busy` is whether the agent was already working on something. `order` is
   * the store's next counter value: replies come back in send order, and this is that order.
   */
  | {
      type: 'sent';
      sessionId: string;
      text: string;
      /** The images the message carries; absent for one with none. */
      images?: ReadonlyArray<SessionImage>;
      /** The files it carries; absent for one with none. */
      files?: ReadonlyArray<SessionFile>;
      busy: boolean;
      at: number;
      order: number;
    }
  /** The server accepted the oldest send still awaiting its ack and named the message `id`. */
  | { type: 'acked'; sessionId: string; id: string }
  /**
   * The server refused a message and the frame does not say which: the refused one is taken to be
   * the oldest send awaiting a reply, in any session, so it does not take the next send's ack. Its
   * bubble becomes an undelivered message with `message` as a notice, and a turn it opened locally
   * is closed again.  `message` is written to be shown.
   */
  | { type: 'refused'; message: string; at: number }
  | { type: 'forceSend'; sessionId: string; key: string }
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

/**
 * Appends `text` to the block `block` of this turn, or starts that block. With `whole` the text
 * replaces what the block holds instead (a blockSnapshot, which carries the block's text so far).
 */
const streamed = (
  s: LiveSession,
  {
    kind,
    block,
    text,
    whole = false,
  }: { kind: 'thinking' | 'answer'; block: number; text: string; whole?: boolean },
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
    const grown = { ...held, text: whole ? text : held.text + text, endedAt: at };
    return { ...s, items: s.items.map((item) => (item === held ? grown : item)) };
  }
  if (held?.kind === 'answer') {
    const grown = { ...held, text: whole ? text : held.text + text };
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

/** Stamps the bubble of the oldest send awaiting an ack with the id the server gave it. */
const acked = (s: LiveSession, id: string): LiveSession => {
  const [head, ...rest] = s.awaiting;
  if (head === undefined) {
    return s;
  }
  // the bubble may be gone (the queue was dropped); the ack is still that send's, so it is consumed
  return {
    ...s,
    awaiting: rest,
    queued: s.queued.map((item) => (item.key === head.key ? { ...item, id } : item)),
    items: s.items.map((item) =>
      item.kind === 'user' && item.key === head.key ? { ...item, id } : item,
    ),
  };
};

/**
 * A tool call started: a row for it, with no result yet. A call is announced as the model begins
 * writing it and again once it is whole (SessionEvent.ts): the second announcement names the row's
 * step and keeps its place and its start, and ends what the model was shown typing into it.
 */
const toolStarted = (
  s: LiveSession,
  event: Extract<SessionEvent, { type: 'toolUse' }>,
  at: number,
): LiveSession => {
  const held = s.items.find((item) => item.kind === 'tool' && item.call.id === event.id);
  if (held !== undefined) {
    return {
      ...running(s, at),
      items: s.items.map((item) =>
        item === held && item.kind === 'tool'
          ? {
              ...item,
              call: { ...item.call, name: event.name, label: event.label, typing: undefined },
            }
          : item,
      ),
    };
  }
  return withItem(running(s, at), (key, turn) => ({
    kind: 'tool',
    key,
    turn,
    call: {
      id: event.id,
      name: event.name,
      label: event.label,
      startedAt: parseStart(event.startedAt),
      result: null,
      over: false,
    },
  }));
};

/**
 * The model is typing into a call: its latest text replaces the last, on a call that is held and
 * has no result. Anything else (a call this page never saw begin, one already answered) is left
 * out rather than given a row of its own.
 */
const toolTyped = (
  s: LiveSession,
  event: Extract<SessionEvent, { type: 'toolTyping' }>,
  at: number,
): LiveSession => {
  const held = s.items.find(
    (item) => item.kind === 'tool' && item.call.id === event.id && item.call.result === null,
  );
  if (held === undefined) {
    return s;
  }
  return {
    ...running(s, at),
    items: s.items.map((item) =>
      item === held && item.kind === 'tool'
        ? { ...item, call: { ...item.call, typing: event.text } }
        : item,
    ),
  };
};

/**
 * A tool answered. The result is kept by id whether or not its call is held, and joins the call
 * when it is.
 */
const toolAnswered = (
  s: LiveSession,
  event: Extract<SessionEvent, { type: 'toolResult' }>,
  at: number,
): LiveSession => {
  const outcome: ToolOutcome = {
    ok: event.ok,
    output: event.output,
    durationMs: event.durationMs,
    childSessionId: event.childSessionId,
    questionId: event.questionId,
  };
  return {
    ...running(s, at),
    results: { ...s.results, [event.id]: { turn: s.turn, outcome } },
    items: s.items.map((item) =>
      item.kind === 'tool' && item.call.id === event.id
        ? { ...item, call: { ...item.call, result: outcome, typing: undefined } }
        : item,
    ),
  };
};

/** The text of the last non-empty answer block of the turn in progress. */
const finalTextOf = (s: LiveSession): string => {
  const last = [...s.items]
    .reverse()
    .find((item) => item.kind === 'answer' && item.turn === s.turn && item.text.trim() !== '');
  return last?.kind === 'answer' ? last.text : '';
};

/** A finished turn's time and tokens for its answer's footer; a stopped or failed turn has no answer. */
const withStats = (
  s: LiveSession,
  event: Extract<SessionEvent, { type: 'turnEnd' }>,
): LiveSession =>
  event.isError || event.cancelled
    ? s
    : withItem(s, (key, turn) => ({
        kind: 'stats',
        key,
        turn,
        durationMs: event.durationMs,
        tokens: event.inputTokens + event.outputTokens,
        finalText: finalTextOf(s),
      }));

/**
 * A message reached the model. A waiting message is matched by the id its `sent` ack gave it,
 * whatever order the hub hands them over in. A delivery matching none is a message this page did
 * not send (a dispatch, a report, an answer, yours from another tab): shown with the words and
 * sender the event carries, unless the page already shows it (a turn's first message you sent).
 */
const messageDelivered = (
  s: LiveSession,
  event: Extract<SessionEvent, { type: 'messageDelivered' }>,
  at: number,
): LiveSession => {
  const held = s.queued.find((item) => item.id === event.id);
  if (held !== undefined) {
    return withItem(
      { ...running(s, at), queued: s.queued.filter((item) => item !== held) },
      (_key, turn) => ({
        kind: 'user',
        key: deliveredMessageKey(event.id),
        turn,
        text: held.text,
        ...(held.images === undefined ? {} : { images: held.images }),
        ...(held.files === undefined ? {} : { files: held.files }),
        at,
        id: event.id,
      }),
    );
  }
  const { text, from } = event;
  const shown = s.items.some((item) => item.kind === 'user' && item.id === event.id);
  if (text === undefined || shown) {
    return running(s, at);
  }
  return withItem(running(s, at), (_key, turn) => ({
    kind: 'user',
    key: deliveredMessageKey(event.id),
    turn,
    text,
    at,
    id: event.id,
    ...(from === undefined ? {} : { from }),
    ...(s.open && event.startsTurn !== true ? { midTurn: true as const } : {}),
  }));
};

/** Streamed text of a thinking or answer block: a delta appends, a blockSnapshot replaces. */
const onBlockEvent = (
  s: LiveSession,
  event: Extract<SessionEvent, { type: 'thinking' | 'answer' | 'blockSnapshot' }>,
  at: number,
): LiveSession => {
  const snapshot = event.type === 'blockSnapshot';
  const kind = event.type === 'blockSnapshot' ? event.kind : event.type;
  // a snapshot of a block that already closed says nothing about what the agent is doing now
  const writing = event.type === 'blockSnapshot' ? event.open : true;
  const grown = streamed(
    running(s, at),
    { kind, block: event.block, text: event.text, whole: snapshot },
    at,
  );
  if (!writing) {
    return grown;
  }
  return { ...grown, activity: kind === 'thinking' ? 'thinking' : 'writing' };
};

const nudgeLabels = { run: 'Run-time nudge', context: 'Context nudge' } as const;

const onTurnEvent = (
  s: LiveSession,
  event: Exclude<
    SessionEvent,
    { type: 'imageAdded' | 'fileAdded' | 'thinking' | 'answer' | 'blockSnapshot' }
  >,
  at: number,
): LiveSession => {
  switch (event.type) {
    case 'context':
      return { ...s, context: { used: event.used, max: event.max, percent: event.percent } };
    case 'cost':
      return { ...s, totalUsd: event.totalUsd };
    case 'messageDelivered':
      return messageDelivered(s, event, at);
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
    case 'toolUse':
      return toolStarted(s, event, at);
    case 'toolTyping':
      return toolTyped(s, event, at);
    case 'toolResult':
      return toolAnswered(s, event, at);
    case 'turnEnd': {
      const marked = event.isError
        ? notice(s, { tone: 'warn', text: 'The turn ended with an error.', keep: true }, at)
        : s;
      const measured = withStats(marked, event);
      return ended(measured, event.cancelled ? 'stopped' : null);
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

const onEvent = (s: LiveSession, event: SessionEvent, at: number): LiveSession => {
  if (event.type === 'imageAdded') {
    // a user's or a forwarded image belongs to its message (a forward's is attached in
    // assembleTranscript); only an agent's is a new part of the turn
    return event.image.source === 'agent'
      ? withItem(s, (key, turn) => ({ kind: 'image', key, turn, image: event.image }))
      : s;
  }
  if (event.type === 'fileAdded') {
    // a user's or a forwarded file belongs to its message, which the transcript carries; the socket
    // puts it in the session's file list (api/files.ts), which a message shown live without its own
    // files reads. Only an agent's is a new part of the turn.
    return event.file.source === 'agent'
      ? withItem(s, (key, turn) => ({ kind: 'file', key, turn, file: event.file }))
      : s;
  }
  if (event.type === 'thinking' || event.type === 'answer' || event.type === 'blockSnapshot') {
    return onBlockEvent(s, event, at);
  }
  return onTurnEvent(s, event, at);
};

/** What `settle` keeps of an ended turn: text and notices the transcript will never hold. */
const survivesSettle = (item: LiveItem): boolean =>
  (item.kind === 'answer' && item.cut !== null) ||
  (item.kind === 'notice' && item.keep) ||
  item.kind === 'stats' ||
  (item.kind === 'user' && item.undelivered === true);

/** Whether `settle` has something to drop: a turn is open, or items the transcript will hold. */
export const awaitsSettle = (s: LiveSession): boolean =>
  s.open || s.items.some((item) => !survivesSettle(item));

const reduceOne = (s: LiveSession, action: LiveAction): LiveSession => {
  switch (action.type) {
    case 'event':
      return { ...onEvent(s, action.event, action.at), lastEventAt: action.at };
    case 'reset':
      return s;
    case 'sent': {
      // a message that finds no turn running starts one, so it is shown as sent at once: no
      // `messageDelivered` ever comes for it, and its ack only stamps the id
      const opens = !(action.busy || s.open);
      const carried = {
        ...(action.images === undefined ? {} : { images: action.images }),
        ...(action.files === undefined ? {} : { files: action.files }),
      };
      const awaiting = [
        ...s.awaiting,
        {
          key: `live-${s.seq}`,
          at: action.at,
          order: action.order,
          opened: opens,
        },
      ];
      return opens
        ? {
            ...withItem(running(s, action.at), (key, turn) => ({
              kind: 'user',
              key,
              turn,
              text: action.text,
              ...carried,
              at: action.at,
            })),
            awaiting,
          }
        : {
            ...s,
            seq: s.seq + 1,
            awaiting,
            queued: [
              ...s.queued,
              {
                key: `live-${s.seq}`,
                text: action.text,
                ...carried,
                at: action.at,
                interrupting: false,
              },
            ],
          };
    }
    case 'acked':
      return acked(s, action.id);
    case 'refused':
      return s;
    case 'forceSend':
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
        // the transcript holds the settled turns' results, so only the later ones are kept
        results: Object.fromEntries(
          Object.entries(s.results).filter(([, kept]) => kept.turn >= action.through),
        ),
        items: s.items
          .filter((item) => item.turn >= action.through || survivesSettle(item))
          .map((item) =>
            item.turn < action.through &&
            (item.kind === 'answer' ||
              item.kind === 'notice' ||
              item.kind === 'user' ||
              item.kind === 'stats') &&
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
    case 'reset':
    case 'refused':
      return null;
    case 'sent':
    case 'acked':
    case 'forceSend':
    case 'cancelled':
    case 'settle':
      return action.sessionId;
    default:
      return assertNever(action);
  }
};

/** The oldest send still awaiting its reply, in any session; replies come back in send order. */
export const oldestAwaiting = (state: LiveState): { id: string; order: number } | null => {
  let oldest: { id: string; order: number } | null = null;
  for (const [id, s] of Object.entries(state)) {
    const [head] = s.awaiting;
    if (head !== undefined && (oldest === null || head.order < oldest.order)) {
      oldest = { id, order: head.order };
    }
  }
  return oldest;
};

/**
 * Undoes the oldest send awaiting a reply, in any session: the one the server just refused. Its
 * bubble leaves the queue (nothing is waiting for it, so no Force send) and shows as not
 * delivered with the refusal beside it; a turn the send opened locally never starts, so it closes.
 */
const refusedSend = (state: LiveState, message: string, at: number): LiveState => {
  const oldest = oldestAwaiting(state);
  if (oldest === null) {
    return state;
  }
  const holder = state[oldest.id] ?? emptyLive;
  const [head, ...rest] = holder.awaiting;
  if (head === undefined) {
    return state;
  }
  const waiting = holder.queued.find((item) => item.key === head.key);
  const settled: LiveSession = {
    ...holder,
    awaiting: rest,
    queued: holder.queued.filter((item) => item !== waiting),
    items: holder.items.map((item) =>
      item.kind === 'user' && item.key === head.key ? { ...item, undelivered: true } : item,
    ),
    ...(head.opened ? { open: false, openedAt: null } : {}),
  };
  const shown =
    waiting === undefined
      ? settled
      : withItem(settled, (key, turn) => ({
          kind: 'user',
          key,
          turn,
          text: waiting.text,
          ...(waiting.images === undefined ? {} : { images: waiting.images }),
          ...(waiting.files === undefined ? {} : { files: waiting.files }),
          at: waiting.at,
          undelivered: true,
        }));
  return {
    ...state,
    [oldest.id]: notice(shown, { tone: 'warn', text: message, keep: true }, at),
  };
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
  if (action.type === 'refused') {
    return refusedSend(state, action.message, action.at);
  }
  const id = sessionOf(action);
  if (id === null) {
    return state;
  }
  if (action.type === 'acked' && state[id] === undefined) {
    // an ack for a session the page does not track (one it did not send to) has nothing to stamp
    return state;
  }
  return { ...state, [id]: reduceOne(state[id] ?? emptyLive, action) };
};
