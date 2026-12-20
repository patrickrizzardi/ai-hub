import type { SessionFile } from '@shared/validation/SessionFile';
import type { SessionImage } from '@shared/validation/SessionImage';
import type { SessionQuestionView } from '@shared/validation/SessionQuestion';

import { assertNever } from '@/lib/assertNever';

import type { Sender, SessionTreeEntry, TranscriptEntry } from '../api/types';
import type { CutState, LiveSession } from './live';
import type { ToolCall } from './tools';
import type { Block } from './storedCopies';
import { joinedSet } from './joinedSet';
import { deliveredMessageKey, withStableKeys, withUniqueKeys } from './messageKey';
import { identityOf } from './rowIdentity';
import { storedCopyCount, storedCopyCountFromStart } from './storedCopies';
import { dispatchTool, isOpen, mergedToolCalls, questionTool } from './tools';

/*
 * One session's chat, assembled from three sources that each know part of it: the transcript the
 * server stores (the words, tool calls and thinking, in order), the live stream folded by live.ts
 * (thinking, the answer being written, notices), and the sessions the agent dispatched
 * (cards). A dispatch call whose result names the session it created is shown as that session's
 * card, in the place of the call; a session no call names (one the transcript has no dispatch
 * call for) gets its card by when it was created against when each stored message was written.
 *
 * A question the agent asked you (the questions read from the hub) is shown the same way: as its
 * card in the place of the question call whose result names it. The open one is the call still
 * waiting, which has no result yet: the call's row gives way to the card, at the foot of the chat,
 * where the agent stopped. A closed one no result names (its run ended before the call answered)
 * goes after the last message written before it was asked.
 */

export type Part =
  /** Narration: a text block of a turn that has not ended, or one an ended turn did not close with. */
  | {
      kind: 'interim';
      key: string;
      text: string;
      /** The agent is writing this block right now, so the page ends it with a caret. */
      writing?: true;
    }
  /** The last text block of a turn that has ended: the answer. */
  | {
      kind: 'final';
      key: string;
      text: string;
      /** The turn's time and tokens; only a turn seen live carries them. */
      stats?: { durationMs: number; tokens: number };
    }
  /** Streamed text that never reached the model or the transcript. */
  | { kind: 'cut'; key: string; text: string; cut: CutState }
  /** `seconds` only for thinking seen live: the transcript does not store how long it took. */
  | { kind: 'thinking'; key: string; text: string; seconds?: number }
  | { kind: 'tool'; key: string; call: ToolCall }
  /** A dispatch call's card; `call` is shown as a plain tool row while that session is unknown. */
  | { kind: 'dispatch'; key: string; childId: string; call?: ToolCall }
  | { kind: 'notice'; key: string; tone: 'warn' | 'info'; text: string }
  /** Images the agent shared, one after another in its turn, drawn as one set. */
  | { kind: 'images'; key: string; images: ReadonlyArray<SessionImage> }
  /** Files the agent shared, one after another in its turn, drawn as one list. */
  | { kind: 'files'; key: string; files: ReadonlyArray<SessionFile> }
  /** A question the agent asked you: the form while it is open, one line once it is not. */
  | { kind: 'question'; key: string; question: SessionQuestionView };

export type Entry =
  | {
      kind: 'user';
      key: string;
      text: string;
      /** The images it carries, above its words; empty for a message with none. */
      images: ReadonlyArray<SessionImage>;
      /** The files it carries, in a list between its images and its words; empty for none. */
      files: ReadonlyArray<SessionFile>;
      who: string;
      whoTip: string;
      undelivered: boolean;
      midTurn: boolean;
      /** When the server stored it, in ms; absent for a message only the live stream has. */
      sentAt?: number | undefined;
    }
  | {
      kind: 'agent';
      key: string;
      parts: ReadonlyArray<Part>;
      /** What a turn took, and the answer it belongs to; only a turn seen live has it. */
      stats?: { durationMs: number; tokens: number; finalText: string };
    };

interface Atom {
  readonly key: string;
  /** The stored message's index; absent for what only the live stream has. */
  readonly index?: number;
  /**
   * A user message's id: the uuid the hub stamped on it, which a stored message and its live copy
   * share. Absent for anything else, and for a message the server recorded no id for.
   */
  readonly id?: string;
  /** When it was written, for placing cards; only stored messages carry a server time. */
  readonly ms: number | null;
  readonly anchor?: number | undefined;
  readonly body:
    | {
        kind: 'user';
        text: string;
        images: ReadonlyArray<SessionImage>;
        files: ReadonlyArray<SessionFile>;
        who: string;
        whoTip: string;
        undelivered: boolean;
        /** A stored message the model got inside a running turn, which does not start one. */
        midTurn?: boolean;
      }
    | { kind: 'say'; text: string; cut: CutState | null }
    | { kind: 'image'; image: SessionImage }
    | { kind: 'file'; file: SessionFile }
    | { kind: 'question'; question: SessionQuestionView }
    | { kind: 'tool'; call: ToolCall }
    | { kind: 'stats'; durationMs: number; tokens: number; finalText: string }
    | { kind: 'thinking'; text: string; seconds?: number }
    | { kind: 'notice'; tone: 'warn' | 'info'; text: string };
}

interface AssembleInput {
  readonly messages: ReadonlyArray<TranscriptEntry>;
  readonly live: LiveSession;
  /** The sessions this session's agent dispatched, in the order they were created. */
  readonly children: ReadonlyArray<SessionTreeEntry>;
  /** The questions this session's agent asked you, oldest first. */
  readonly questions: ReadonlyArray<SessionQuestionView>;
  /** The session's agent is working: a call with no result in a turn still running is in progress. */
  readonly active: boolean;
  /** The agent name of a session that sent a message here; a session not known reads as "Agent". */
  readonly senderName: (sessionId: string) => string;
  /**
   * The session's images forwarded by another agent (source `forward`). A forward's message shows
   * live before the transcript holds it, with no images of its own, so it takes the ones whose
   * messageId is its id.
   */
  readonly forwards?: ReadonlyArray<SessionImage>;
  /**
   * The session's files its messages carried. A message the live view shows that this page did not
   * send (so it holds no files of its own) takes the ones whose messageId is its id.
   */
  readonly sessionFiles?: ReadonlyArray<SessionFile>;
}

const youTip = 'You sent this message.';
const youLabel = 'You';
const youInterruptedLabel = `${youLabel} · interrupted the step`;

/** Whether the owner wrote this message, as against another agent or the hub. */
export const isFromOwner = (entry: { readonly who: string }): boolean =>
  entry.who === youLabel || entry.who === youInterruptedLabel;

/**
 * Who a user message came from, stored or live, and what that label means. A message from another
 * agent reads "Message from X" whatever it carries (a dispatch, a consult question, a report), since
 * the transcript does not record which.
 */
const senderOf = (
  { from, interrupted }: { readonly from?: Sender | undefined; readonly interrupted: boolean },
  senderName: (sessionId: string) => string,
): { who: string; whoTip: string } => {
  if (from?.kind === 'hub') {
    return {
      who: 'Hub',
      whoTip: 'The hub wrote this itself, such as a nudge or a report from an agent it ran.',
    };
  }
  if (from?.kind === 'session') {
    const name = senderName(from.sessionId);
    return {
      who: `Message from ${name}`,
      whoTip: `${name}, another agent in this tree, sent this message.`,
    };
  }
  return interrupted
    ? {
        who: youInterruptedLabel,
        whoTip: 'You sent this and stopped the step in progress.',
      }
    : { who: youLabel, whoTip: youTip };
};

const storedAtom = (
  entry: TranscriptEntry,
  calls: ReadonlyMap<string, ToolCall>,
  senderName: (sessionId: string) => string,
): Atom | null => {
  if (entry.type === 'toolResult') {
    return null;
  }
  if (entry.type === 'file') {
    const shared = Date.parse(entry.file.createdAt);
    return {
      key: `m${entry.index}`,
      index: entry.index,
      ms: Number.isNaN(shared) ? null : shared,
      body: { kind: 'file', file: entry.file },
    };
  }
  if (entry.type === 'image') {
    const shared = Date.parse(entry.image.createdAt);
    return {
      key: `m${entry.index}`,
      index: entry.index,
      ms: Number.isNaN(shared) ? null : shared,
      body: { kind: 'image', image: entry.image },
    };
  }
  const ms = Date.parse(entry.type === 'toolUse' ? entry.startedAt : entry.timestamp);
  const base = { key: `m${entry.index}`, index: entry.index, ms: Number.isNaN(ms) ? null : ms };
  if (entry.type === 'toolUse') {
    const call = calls.get(entry.id);
    return call === undefined ? null : { ...base, body: { kind: 'tool', call } };
  }
  if (entry.type === 'thinking') {
    return { ...base, body: { kind: 'thinking', text: entry.text } };
  }
  if (entry.role === 'assistant') {
    return { ...base, body: { kind: 'say', text: entry.text, cut: null } };
  }
  return {
    ...base,
    ...(entry.id === undefined ? {} : { id: entry.id, key: deliveredMessageKey(entry.id) }),
    body: {
      kind: 'user',
      text: entry.text,
      images: entry.images ?? [],
      files: entry.files ?? [],
      ...senderOf(entry, senderName),
      undelivered: false,
      midTurn: entry.midTurn,
    },
  };
};

const liveAtoms = (
  live: LiveSession,
  senderName: (sessionId: string) => string,
  forwards: ReadonlyArray<SessionImage>,
  sessionFiles: ReadonlyArray<SessionFile>,
): Array<Atom> =>
  live.items.flatMap((item): Array<Atom> => {
    const base = { key: item.key, ms: null };
    switch (item.kind) {
      case 'user':
        return [
          {
            ...base,
            ...(item.id === undefined ? {} : { id: item.id }),
            anchor: item.anchor,
            body: {
              kind: 'user',
              text: item.text,
              images:
                item.images ??
                (item.id === undefined
                  ? []
                  : forwards.filter((image) => image.messageId === item.id)),
              files:
                item.files ??
                (item.id === undefined
                  ? []
                  : sessionFiles.filter((file) => file.messageId === item.id)),
              ...senderOf({ from: item.from, interrupted: false }, senderName),
              undelivered: item.undelivered === true,
              ...(item.midTurn === true ? { midTurn: true } : {}),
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
      case 'tool':
        return [{ ...base, ms: item.call.startedAt, body: { kind: 'tool', call: item.call } }];
      case 'image':
        return [{ ...base, body: { kind: 'image', image: item.image } }];
      case 'file':
        return [{ ...base, body: { kind: 'file', file: item.file } }];
      case 'stats':
        return [
          {
            ...base,
            anchor: item.anchor,
            body: {
              kind: 'stats',
              durationMs: item.durationMs,
              tokens: item.tokens,
              finalText: item.finalText,
            },
          },
        ];
      default:
        return [];
    }
  });

/** Stored messages in order, with the kept live atoms of settled turns slotted in at their anchor. */
const interleave = (stored: ReadonlyArray<Atom>, live: ReadonlyArray<Atom>): Array<Atom> => {
  // settled turns and matched messages anchor in the order they happened, but the sort keeps the
  // walk below right whichever came first; it is stable, so equal anchors keep their live order
  const anchored = live
    .filter((atom) => atom.anchor !== undefined)
    .sort((a, b) => (a.anchor ?? 0) - (b.anchor ?? 0));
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

/** The words an atom holds when it is a thinking or an answer block, else null. */
const blockOf = (atom: Atom): Block | null => {
  const { body } = atom;
  if (body.kind === 'thinking') {
    return { kind: 'thinking', text: body.text };
  }
  return body.kind === 'say' ? { kind: 'say', text: body.text } : null;
};

/**
 * The live atoms without the blocks the stored transcript already holds. A page that opened (or
 * reconnected) while a turn ran read the transcript, which holds the turn's finished blocks as it
 * runs, after its live copy had begun: the first live blocks are then the last stored ones, and
 * drawn twice the stored answer is not the turn's last block, so it reads as narration. Only a
 * live copy that begins with words can share them: one that begins with your message saw the whole
 * turn, and a kept answer (stopped or discarded) is not in the transcript.
 */
const withoutStoredCopies = (
  stored: ReadonlyArray<Atom>,
  live: ReadonlyArray<Atom>,
): Array<Atom> => {
  const firstUser = live.findIndex((atom) => atom.body.kind === 'user');
  const head = (firstUser === -1 ? live : live.slice(0, firstUser)).filter(
    (atom) => atom.anchor === undefined && !(atom.body.kind === 'say' && atom.body.cut !== null),
  );
  // the transcript leaves a block of only whitespace out, so the live one has no stored copy and
  // is no part of the match: left in, it would break the whole-turn run of matching blocks
  const worded = head.filter((atom) => (blockOf(atom)?.text.trim() ?? '') !== '');
  const liveBlocks = worded.flatMap((atom) => blockOf(atom) ?? []);
  // the stored blocks of the turn in progress: after the message that started it, one sent into
  // the turn (midTurn) not counting
  const turnStart = stored
    .map((atom) => atom.body.kind === 'user' && atom.body.midTurn !== true)
    .lastIndexOf(true);
  const storedBlocks = stored.slice(turnStart + 1).flatMap((atom) => blockOf(atom) ?? []);
  const copies = storedCopyCount(storedBlocks, liveBlocks);
  if (copies === 0) {
    return [...live];
  }
  const held = new Set(worded.slice(0, copies));
  return live.filter((atom) => !held.has(atom));
};

/** Whether a live atom can be held by a stored block: streamed, not yet settled, not a cut answer. */
const matchesStoredBlock = (atom: Atom): boolean =>
  atom.anchor === undefined && !(atom.body.kind === 'say' && atom.body.cut !== null);

/**
 * The live atoms without the messages the transcript holds, found by identity. A live message
 * (user item) whose id is a stored message's id is that message: the stored copy shows it, and the
 * live one goes. The live blocks that follow it, up to the next live message, are the turn that
 * message started, so they are lined up with the stored blocks after it, up to the next stored
 * message, from the start (storedCopyCountFromStart): the ones the transcript holds go. Rules
 * notices that came right after the message stay, since the transcript holds no such line, and
 * are placed right after its stored copy. Everything else live (a notice, an image) stays as it
 * is. A message with no stored copy yet (or no id yet) is left whole with its blocks. O(S + L)
 * time and O(S) memory for S stored and L live atoms.
 */
const withoutStoredMessages = (
  stored: ReadonlyArray<Atom>,
  live: ReadonlyArray<Atom>,
): Array<Atom> => {
  const storedAt = new Map<string, number>();
  stored.forEach((atom, position) => {
    if (atom.body.kind === 'user' && atom.id !== undefined) {
      storedAt.set(atom.id, position);
    }
  });
  const result: Array<Atom> = [];
  let at = 0;
  while (at < live.length) {
    const message = live[at];
    const position =
      message?.body.kind === 'user' && message.anchor === undefined && message.id !== undefined
        ? storedAt.get(message.id)
        : undefined;
    if (message === undefined || position === undefined) {
      if (message !== undefined) {
        result.push(message);
      }
      at += 1;
      continue;
    }
    let end = at + 1;
    while (end < live.length && live[end]?.body.kind !== 'user') {
      end += 1;
    }
    const turn = live.slice(at + 1, end);
    let notices = 0;
    while (turn[notices]?.body.kind === 'notice') {
      notices += 1;
    }
    // the transcript holds no rules line, so it stays: right after the message it belongs to
    const after = (stored[position]?.index ?? position) + 1;
    result.push(...turn.slice(0, notices).map((notice) => ({ ...notice, anchor: after })));
    const rest = turn.slice(notices);
    const turnEnd = stored.findIndex((atom, next) => next > position && atom.body.kind === 'user');
    const storedBlocks = stored
      .slice(position + 1, turnEnd === -1 ? undefined : turnEnd)
      .flatMap((atom) => blockOf(atom) ?? []);
    // as in withoutStoredCopies, a block of only whitespace is not in the transcript
    const worded = rest.filter(
      (atom) => matchesStoredBlock(atom) && (blockOf(atom)?.text.trim() ?? '') !== '',
    );
    const copies = storedCopyCountFromStart(
      storedBlocks,
      worded.flatMap((atom) => blockOf(atom) ?? []),
    );
    const held = new Set(worded.slice(0, copies));
    result.push(...rest.filter((atom) => !held.has(atom)));
    at = end;
  }
  return result;
};

/** The dispatch call a card placed by creation time stands in for: one that already answered. */
const cardCall = (childId: string): ToolCall => ({
  id: `card-${childId}`,
  name: dispatchTool,
  label: '',
  startedAt: null,
  result: { ok: true, output: '', durationMs: 0, childSessionId: childId },
  over: false,
});

/** Cards for sessions no dispatch call names did not place, after the stored message written before them. */
const placeCards = (atoms: Array<Atom>, children: ReadonlyArray<SessionTreeEntry>): void => {
  const carded = new Set(
    atoms.flatMap((atom) =>
      atom.body.kind === 'tool' && atom.body.call.result?.childSessionId !== undefined
        ? [atom.body.call.result.childSessionId]
        : [],
    ),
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
    while (atoms[at]?.key.startsWith('card-') === true && at > 0) {
      at += 1;
    }
    atoms.splice(at, 0, {
      key: `card-${child.id}`,
      ms: null,
      body: { kind: 'tool', call: cardCall(child.id) },
    });
  }
};

/**
 * Question calls as their questions' cards: a call whose result names a question becomes its card,
 * and a call still waiting gives way to the card of a question no result names yet (the open one,
 * or one just answered whose result is on its way). Answers the ids it placed.
 */
const linkQuestions = (
  atoms: Array<Atom>,
  questions: ReadonlyArray<SessionQuestionView>,
  active: boolean,
): Set<string> => {
  const byId = new Map(questions.map((question) => [question.id, question]));
  const named = new Set(
    atoms.flatMap((atom) =>
      atom.body.kind === 'tool' &&
      atom.body.call.name === questionTool &&
      byId.has(atom.body.call.result?.questionId ?? '')
        ? [atom.body.call.result?.questionId ?? '']
        : [],
    ),
  );
  const unnamed = questions.some((question) => !named.has(question.id));
  const placed = new Set<string>();
  for (let at = atoms.length - 1; at >= 0; at -= 1) {
    const atom = atoms[at];
    if (atom?.body.kind !== 'tool' || atom.body.call.name !== questionTool) {
      continue;
    }
    const { call } = atom.body;
    const question = byId.get(call.result?.questionId ?? '');
    if (question !== undefined && !placed.has(question.id)) {
      placed.add(question.id);
      atoms[at] = { ...atom, body: { kind: 'question', question } };
    } else if (unnamed && isOpen(call, active)) {
      atoms.splice(at, 1);
    }
  }
  return placed;
};

/** The questions no call placed: the open one at the foot, a closed one after what came before it. */
const placeQuestions = (
  atoms: Array<Atom>,
  questions: ReadonlyArray<SessionQuestionView>,
  placed: ReadonlySet<string>,
): void => {
  for (const question of questions) {
    if (placed.has(question.id)) {
      continue;
    }
    const atom: Atom = {
      key: `question-${question.id}`,
      ms: null,
      body: { kind: 'question', question },
    };
    if (question.state === 'open') {
      atoms.push(atom);
      continue;
    }
    const asked = Date.parse(question.createdAt);
    let after = -1;
    atoms.forEach((held, position) => {
      if (held.ms !== null && held.ms <= asked) {
        after = position;
      }
    });
    atoms.splice(after + 1, 0, atom);
  }
};

const partOf = (atom: Atom, linked: Set<string>): Part | null => {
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
      return {
        kind: 'thinking',
        key,
        text: body.text,
        ...(body.seconds === undefined ? {} : { seconds: body.seconds }),
      };
    case 'notice':
      return { kind: 'notice', key, tone: body.tone, text: body.text };
    case 'image':
      return { kind: 'images', key, images: [body.image] };
    case 'file':
      return { kind: 'files', key, files: [body.file] };
    case 'question':
      return { kind: 'question', key, question: body.question };
    case 'tool': {
      const childId = body.call.result?.childSessionId;
      // a session continued by a later dispatch is named again: it keeps its first call's card,
      // and the later calls show as plain rows
      if (childId === undefined || linked.has(childId)) {
        return { kind: 'tool', key, call: body.call };
      }
      linked.add(childId);
      return { kind: 'dispatch', key, childId, call: body.call };
    }
    case 'user':
    case 'stats':
      return null;
    default:
      return assertNever(body);
  }
};

/**
 * A turn that has ended, with its last text block as its answer, whatever follows it (a call, a
 * result, thinking, a card, a notice, images): the agent's own last words are what it told you.
 * Text written after a later call takes over, and the earlier one stays narration. Position among
 * its texts is all a stored transcript offers: its entries carry no stop reason. A turn that is
 * still running has no answer yet, so none of its text switches look while it runs (see the
 * caller). O(parts) time, O(parts) memory: one reverse scan and one copy.
 */
const withAnswer = (entry: Extract<Entry, { kind: 'agent' }>): Entry => {
  const last = [...entry.parts].reverse().find((part) => part.kind === 'interim');
  if (last === undefined) {
    return entry;
  }
  // a turn's figures go to the answer they were measured for: another turn's answer gets none
  const stats =
    entry.stats?.finalText.trim() === last.text.trim()
      ? { durationMs: entry.stats.durationMs, tokens: entry.stats.tokens }
      : undefined;
  return {
    ...entry,
    parts: entry.parts.map((part) =>
      part === last
        ? {
            kind: 'final',
            key: last.key,
            text: last.text,
            ...(stats === undefined ? {} : { stats }),
          }
        : part,
    ),
  };
};

/**
 * A running turn whose last part is text the agent is still writing: that block gets `writing`, so
 * it ends with a caret. A call, thinking or card after the text means it is finished. O(1) time
 * and memory besides the part copy.
 */
const withWritingCaret = (entry: Extract<Entry, { kind: 'agent' }>, writing: boolean): Entry => {
  const last = entry.parts.at(-1);
  if (!writing || last?.kind !== 'interim') {
    return entry;
  }
  return { ...entry, parts: [...entry.parts.slice(0, -1), { ...last, writing: true }] };
};

/**
 * The chat, top to bottom: your messages and the agent's turns, with cards where dispatches
 * happened and where the agent asked you something.
 */
export const assembleTranscript = ({
  messages,
  live,
  children,
  questions,
  active,
  senderName,
  forwards = [],
  sessionFiles = [],
}: AssembleInput): Array<Entry> => {
  // each call is shown once, merged from what the transcript and the live stream both know
  const calls = mergedToolCalls(messages, live);
  const held = new Set(messages.flatMap((entry) => (entry.type === 'toolUse' ? [entry.id] : [])));
  const stored = withUniqueKeys(
    messages.flatMap((message) => storedAtom(message, calls, senderName) ?? []),
  );
  const fresh = liveAtoms(live, senderName, forwards, sessionFiles).flatMap((atom): Array<Atom> => {
    if (atom.body.kind !== 'tool') {
      return [atom];
    }
    const call = calls.get(atom.body.call.id) ?? atom.body.call;
    return held.has(call.id) ? [] : [{ ...atom, body: { kind: 'tool', call } }];
  });
  const atoms = interleave(
    stored,
    withoutStoredMessages(stored, withoutStoredCopies(stored, fresh)),
  );
  // a dispatch call still in progress may be about to claim a session
  const claiming = atoms.some(
    (atom) =>
      atom.body.kind === 'tool' &&
      atom.body.call.name === dispatchTool &&
      isOpen(atom.body.call, active),
  );
  if (!claiming) {
    placeCards(atoms, children);
  }
  placeQuestions(atoms, questions, linkQuestions(atoms, questions, active));

  const entries: Array<Entry> = [];
  const linked = new Set<string>();
  for (const atom of withStableKeys(atoms, identityOf)) {
    if (atom.body.kind === 'user') {
      entries.push({
        kind: 'user',
        key: atom.key,
        text: atom.body.text,
        images: atom.body.images,
        files: atom.body.files,
        who: atom.body.who,
        whoTip: atom.body.whoTip,
        undelivered: atom.body.undelivered,
        midTurn: atom.body.midTurn === true,
        sentAt: atom.ms ?? undefined,
      });
      continue;
    }
    if (atom.body.kind === 'stats') {
      const last = entries.at(-1);
      if (last?.kind === 'agent') {
        entries[entries.length - 1] = { ...last, stats: atom.body };
      }
      continue;
    }
    const part = partOf(atom, linked);
    if (part === null) {
      continue;
    }
    const last = entries.at(-1);
    const lastPart = last?.kind === 'agent' ? last.parts.at(-1) : undefined;
    const joined = lastPart === undefined ? null : joinedSet(lastPart, part);
    if (last?.kind === 'agent' && joined !== null) {
      entries[entries.length - 1] = { ...last, parts: [...last.parts.slice(0, -1), joined] };
    } else if (last?.kind === 'agent') {
      entries[entries.length - 1] = { ...last, parts: [...last.parts, part] };
    } else {
      entries.push({ kind: 'agent', key: `turn-${atom.key}`, parts: [part] });
    }
  }

  return entries.map((entry, position) => {
    if (entry.kind !== 'agent') {
      return entry;
    }
    const running = (active || live.open) && position === entries.length - 1;
    return running ? withWritingCaret(entry, live.activity === 'writing') : withAnswer(entry);
  });
};
