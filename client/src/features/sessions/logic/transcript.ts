import { assertNever } from '@/lib/assertNever';

import type { SessionTreeEntry, TranscriptMessage } from '../api/types';
import type { CutState, LiveSession } from './live';

/*
 * One session's chat, assembled from three sources that each know part of it: the transcript the
 * server stores (the words, in order, no tool calls or thinking), the live stream folded by
 * live.ts (thinking, the answer being written, notices), and the sessions the agent dispatched
 * (cards). The transcript has no tool or dispatch events, so a card is placed by when its session
 * was created against when each stored message was written, or, live, by the moment the dispatch's
 * message crossed the socket.
 */

export type Part =
  /** Mid-turn narration: an answer block that something else followed. */
  | { kind: 'interim'; key: string; text: string }
  /** The turn's last block: the answer. `streaming` while the turn is still writing it. */
  | { kind: 'final'; key: string; text: string; streaming: boolean }
  /** Streamed text that never reached the model or the transcript. */
  | { kind: 'cut'; key: string; text: string; cut: CutState }
  | { kind: 'thinking'; key: string; text: string; seconds: number }
  | { kind: 'dispatch'; key: string; childId: string }
  | { kind: 'notice'; key: string; tone: 'warn' | 'info'; text: string };

export type Entry =
  | { kind: 'user'; key: string; text: string; who: string; undelivered: boolean }
  | { kind: 'agent'; key: string; parts: ReadonlyArray<Part> };

interface Atom {
  readonly key: string;
  /** The stored message's index; absent for what only the live stream has. */
  readonly index?: number;
  /** When it was written, for placing cards; only stored messages carry a server time. */
  readonly ms: number | null;
  readonly anchor?: number | undefined;
  readonly body:
    | { kind: 'user'; text: string; who: string; undelivered: boolean }
    | { kind: 'say'; text: string; cut: CutState | null }
    | { kind: 'thinking'; text: string; seconds: number }
    | { kind: 'notice'; tone: 'warn' | 'info'; text: string }
    | { kind: 'dispatch'; childId: string };
}

interface AssembleInput {
  readonly messages: ReadonlyArray<TranscriptMessage>;
  readonly live: LiveSession;
  /** The sessions this session's agent dispatched, in the order they were created. */
  readonly children: ReadonlyArray<SessionTreeEntry>;
  /** The agent whose dispatch opened this session; null for a session you started. */
  readonly dispatcher: string | null;
}

const storedAtom = (message: TranscriptMessage, dispatcher: string | null): Atom => {
  const ms = Date.parse(message.timestamp);
  const base = { key: `m${message.index}`, index: message.index, ms: Number.isNaN(ms) ? null : ms };
  if (message.role === 'assistant') {
    return { ...base, body: { kind: 'say', text: message.text, cut: null } };
  }
  let who = 'You';
  if (message.fromHub) {
    who = 'Hub';
  } else if (message.index === 0 && dispatcher !== null) {
    who = dispatcher;
  } else if (message.interrupted) {
    who = 'You · interrupted the step';
  }
  return { ...base, body: { kind: 'user', text: message.text, who, undelivered: false } };
};

const liveAtoms = (live: LiveSession): Array<Atom> =>
  live.items.flatMap((item): Array<Atom> => {
    const base = { key: item.key, ms: null };
    switch (item.kind) {
      case 'user':
        return [
          {
            ...base,
            anchor: item.anchor,
            body: {
              kind: 'user',
              text: item.text,
              who: 'You',
              undelivered: item.undelivered === true,
            },
          },
        ];
      case 'answer':
        return [
          { ...base, anchor: item.anchor, body: { kind: 'say', text: item.text, cut: item.cut } },
        ];
      case 'thinking':
        return [
          {
            ...base,
            body: {
              kind: 'thinking',
              text: item.text,
              seconds: Math.round((item.endedAt - item.startedAt) / 1_000),
            },
          },
        ];
      case 'notice':
        return [
          {
            ...base,
            anchor: item.anchor,
            body: { kind: 'notice', tone: item.tone, text: item.text },
          },
        ];
      case 'dispatch':
        return [{ ...base, body: { kind: 'dispatch', childId: item.childId } }];
      default:
        return [];
    }
  });

/** Stored messages in order, with the kept live atoms of settled turns slotted in at their anchor. */
const interleave = (stored: ReadonlyArray<Atom>, live: ReadonlyArray<Atom>): Array<Atom> => {
  const anchored = live.filter((atom) => atom.anchor !== undefined);
  const result: Array<Atom> = [];
  let next = 0;
  for (const atom of stored) {
    while (next < anchored.length && (anchored[next]?.anchor ?? 0) <= (atom.index ?? 0)) {
      const slot = anchored[next];
      if (slot !== undefined) {
        result.push(slot);
      }
      next += 1;
    }
    result.push(atom);
  }
  result.push(...anchored.slice(next), ...live.filter((atom) => atom.anchor === undefined));
  return result;
};

/** Cards for sessions the live stream did not place, after the stored message written before them. */
const placeCards = (atoms: Array<Atom>, children: ReadonlyArray<SessionTreeEntry>): void => {
  const carded = new Set(
    atoms.flatMap((atom) => (atom.body.kind === 'dispatch' ? [atom.body.childId] : [])),
  );
  for (const child of children) {
    if (carded.has(child.id)) {
      continue;
    }
    const created = Date.parse(child.createdAt);
    let after = -1;
    atoms.forEach((atom, position) => {
      if (atom.index !== undefined && atom.ms !== null && atom.ms <= created) {
        after = position;
      }
    });
    // written before any stored message (or with none stored yet): after the first, else at the end
    const fallback = atoms.some((atom) => atom.index !== undefined) ? 1 : atoms.length;
    let at = after === -1 ? fallback : after + 1;
    // cards that share a spot keep the order their sessions were created in
    while (atoms[at]?.body.kind === 'dispatch' && at > 0) {
      at += 1;
    }
    atoms.splice(at, 0, {
      key: `card-${child.id}`,
      ms: null,
      body: { kind: 'dispatch', childId: child.id },
    });
  }
};

const partOf = (atom: Atom): Part | null => {
  const { body, key } = atom;
  switch (body.kind) {
    case 'say':
      if (body.text.trim() === '') {
        return null;
      }
      return body.cut === null
        ? { kind: 'interim', key, text: body.text }
        : { kind: 'cut', key, text: body.text, cut: body.cut };
    case 'thinking':
      return { kind: 'thinking', key, text: body.text, seconds: body.seconds };
    case 'notice':
      return { kind: 'notice', key, tone: body.tone, text: body.text };
    case 'dispatch':
      return { kind: 'dispatch', key, childId: body.childId };
    case 'user':
      return null;
    default:
      return assertNever(body);
  }
};

/** The chat, top to bottom: your messages and the agent's turns, with cards where dispatches happened. */
export const assembleTranscript = ({
  messages,
  live,
  children,
  dispatcher,
}: AssembleInput): Array<Entry> => {
  const stored = messages.map((message) => storedAtom(message, dispatcher));
  const atoms = interleave(stored, liveAtoms(live));
  placeCards(atoms, children);

  const entries: Array<Entry> = [];
  for (const atom of atoms) {
    if (atom.body.kind === 'user') {
      entries.push({
        kind: 'user',
        key: atom.key,
        text: atom.body.text,
        who: atom.body.who,
        undelivered: atom.body.undelivered,
      });
      continue;
    }
    const part = partOf(atom);
    if (part === null) {
      continue;
    }
    const last = entries.at(-1);
    if (last?.kind === 'agent') {
      entries[entries.length - 1] = { ...last, parts: [...last.parts, part] };
    } else {
      entries.push({ kind: 'agent', key: `turn-${atom.key}`, parts: [part] });
    }
  }

  // the last block of an agent's turn is its answer (a notice after it does not change that); a
  // turn still writing has not finished it
  return entries.map((entry, position) => {
    if (entry.kind !== 'agent') {
      return entry;
    }
    const last = [...entry.parts].reverse().find((part) => part.kind !== 'notice');
    if (last?.kind !== 'interim') {
      return entry;
    }
    const streaming = live.open && position === entries.length - 1;
    return {
      ...entry,
      parts: entry.parts.map((part) =>
        part === last ? { kind: 'final', key: last.key, text: last.text, streaming } : part,
      ),
    };
  });
};
