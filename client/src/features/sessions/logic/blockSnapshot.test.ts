import { expect, test } from 'bun:test';

import type { SessionEvent, TranscriptEntry } from '../api/types';
import type { LiveAction, LiveSession } from './live';
import { emptyLive, liveReducer } from './live';
import { assembleTranscript } from './transcript';

const event = (body: Record<string, unknown>): LiveAction => ({
  type: 'event',
  event: { ...body, sessionId: 's1' } as SessionEvent,
  at: 1_000,
});
const snapshot = (kind: 'thinking' | 'answer', block: number, text: string): LiveAction =>
  event({ type: 'blockSnapshot', kind, block, text });
const delta = (kind: 'thinking' | 'answer', block: number, text: string): LiveAction =>
  event({ type: kind, block, text });

const fold = (actions: ReadonlyArray<LiveAction>): LiveSession =>
  actions.reduce(liveReducer, {})['s1'] ?? emptyLive;

/** What the page draws for the live copy's thinking and answer blocks: kind and text. */
const blocksOf = (live: LiveSession): Array<[string, string]> =>
  live.items.flatMap((item) =>
    item.kind === 'thinking' || item.kind === 'answer' ? [[item.kind, item.text]] : [],
  );

// Bug: a page opened mid-block shows only the text written after it subscribed, so the block
// starts mid-sentence until the turn ends. Tier: High (reducer over snapshot, delta and reconnect
// orderings; the snapshot replaces where a delta appends).
interface LiveCase {
  name: string;
  actions: Array<LiveAction>;
  blocks: Array<[string, string]>;
}
const liveCases: Array<LiveCase> = [
  {
    name: 'a snapshot opens the block with its whole text so far',
    actions: [snapshot('answer', 2, 'The start, ')],
    blocks: [['answer', 'The start, ']],
  },
  {
    name: 'deltas after the snapshot continue it, with no gap and no repeat',
    actions: [
      snapshot('thinking', 0, 'Plan: '),
      delta('thinking', 0, 'one'),
      delta('thinking', 0, ' two'),
    ],
    blocks: [['thinking', 'Plan: one two']],
  },
  {
    name: 'a snapshot of a block the page already holds replaces it, never appends',
    actions: [delta('answer', 1, 'The sta'), snapshot('answer', 1, 'The start, ')],
    blocks: [['answer', 'The start, ']],
  },
  {
    name: 'a reconnect resets the live copy, and its snapshot restores the block whole',
    actions: [
      delta('answer', 1, 'The sta'),
      { type: 'reset' },
      snapshot('answer', 1, 'The start, of it'),
      delta('answer', 1, ' goes on'),
    ],
    blocks: [['answer', 'The start, of it goes on']],
  },
  {
    name: 'a snapshot touches only its own block',
    actions: [delta('thinking', 0, 'done thinking'), snapshot('answer', 1, 'writing')],
    blocks: [
      ['thinking', 'done thinking'],
      ['answer', 'writing'],
    ],
  },
];
test.each(liveCases)('$name', ({ actions, blocks }) => {
  expect(blocksOf(fold(actions))).toEqual(blocks);
});

const message = (index: number, role: 'user' | 'assistant', text: string): TranscriptEntry => ({
  type: 'message',
  index,
  role,
  text,
  timestamp: '2026-11-26T10:00:00Z',
  midTurn: false,
  rulesAdded: false,
  interrupted: false,
  fromHub: false,
});
const storedThinking = (index: number, text: string): TranscriptEntry => ({
  type: 'thinking',
  index,
  text,
  timestamp: '2026-11-26T10:00:01Z',
});

const shapeOf = (stored: Array<TranscriptEntry>, live: LiveSession): string => {
  const [, turn] = assembleTranscript({
    messages: stored,
    live,
    children: [],
    questions: [],
    active: true,
    senderName: () => 'Agent',
  });
  return turn?.kind === 'agent' ? turn.parts.map((part) => `${part.kind}`).join(' ') : 'no turn';
};

// Bug: the open block's snapshot drawn next to its own stored copy (the CLI stores a block when it
// ends, which can be between the snapshot and the transcript read), or next to the earlier blocks
// the transcript holds. Tier: High (the merge of stored and live blocks is a pure function).
interface StoredCase {
  name: string;
  stored: Array<TranscriptEntry>;
  actions: Array<LiveAction>;
  shape: string;
}
const storedCases: Array<StoredCase> = [
  {
    name: 'earlier blocks stored, the open answer only in the snapshot: each shown once',
    stored: [message(0, 'user', 'go'), storedThinking(1, 'Plan it.')],
    actions: [snapshot('answer', 1, 'All **done** so far')],
    shape: 'thinking final',
  },
  {
    name: 'the open block ended and was stored before the read: snapshot and stored copy show once',
    stored: [
      message(0, 'user', 'go'),
      storedThinking(1, 'Plan it.'),
      message(2, 'assistant', 'All **done**.'),
    ],
    actions: [snapshot('answer', 1, 'All **done**.')],
    shape: 'thinking final',
  },
  {
    name: 'the stored thinking is also the snapshot of the open thinking block: shown once',
    stored: [message(0, 'user', 'go'), storedThinking(1, 'Plan it.')],
    actions: [snapshot('thinking', 0, 'Plan it.')],
    shape: 'thinking',
  },
];
test.each(storedCases)('$name', ({ stored, actions, shape }) => {
  expect(shapeOf(stored, fold(actions))).toBe(shape);
});
