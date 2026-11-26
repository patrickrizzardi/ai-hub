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
const snapshot = (
  kind: 'thinking' | 'answer',
  block: number,
  text: string,
  open = true,
): LiveAction => event({ type: 'blockSnapshot', kind, block, text, open });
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
  /** What the agent is doing after them; absent where the case does not look. */
  activity?: LiveSession['activity'];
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
    name: 'closed blocks and the open one arrive as one snapshot each, in order',
    actions: [
      snapshot('thinking', 0, 'Plan it.', false),
      snapshot('answer', 1, 'Said so far, ', false),
      snapshot('thinking', 2, 'Now writing', true),
      delta('thinking', 2, ' on'),
    ],
    blocks: [
      ['thinking', 'Plan it.'],
      ['answer', 'Said so far, '],
      ['thinking', 'Now writing on'],
    ],
    activity: 'thinking',
  },
  {
    name: 'a closed block says nothing about what the agent is doing now',
    actions: [snapshot('answer', 0, 'Said, then called a tool', false)],
    blocks: [['answer', 'Said, then called a tool']],
    activity: null,
  },
  {
    name: 'a reconnect after closed blocks restores every block, none twice',
    actions: [
      delta('thinking', 0, 'Plan'),
      delta('answer', 1, 'Said'),
      { type: 'reset' },
      snapshot('thinking', 0, 'Plan it.', false),
      snapshot('answer', 1, 'Said so far', true),
      delta('answer', 1, ' and on'),
    ],
    blocks: [
      ['thinking', 'Plan it.'],
      ['answer', 'Said so far and on'],
    ],
    activity: 'writing',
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
test.each(liveCases)('$name', ({ actions, blocks, activity }) => {
  const live = fold(actions);
  expect(blocksOf(live)).toEqual(blocks);
  if (activity !== undefined) {
    expect(live.activity).toBe(activity);
  }
});

const message = (
  index: number,
  role: 'user' | 'assistant',
  text: string,
  midTurn = false,
): TranscriptEntry => ({
  type: 'message',
  index,
  role,
  text,
  timestamp: '2026-11-26T10:00:00Z',
  midTurn,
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

/** The chat top to bottom: your messages, and each agent turn as its parts. */
const shapeOf = (stored: Array<TranscriptEntry>, live: LiveSession): string =>
  assembleTranscript({
    messages: stored,
    live,
    children: [],
    questions: [],
    active: true,
    senderName: () => 'Agent',
  })
    .map((entry) =>
      entry.kind === 'user' ? 'user' : entry.parts.map((part) => part.kind).join(' '),
    )
    .join(' | ');

// Bug: a block drawn twice, once from the transcript and once from the snapshot a page is sent on
// joining (the CLI stores a block only some time after it ends, so the snapshot holds every block
// of the turn and the transcript some of them, ahead of or behind it, and a message sent into the
// turn splits the stored blocks). Tier: High (the merge of stored and live blocks is a pure
// function). Each case shows both blocks once as one running turn.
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
    shape: 'user | thinking interim',
  },
  {
    name: 'the open block ended and was stored before the read: snapshot and stored copy show once',
    stored: [
      message(0, 'user', 'go'),
      storedThinking(1, 'Plan it.'),
      message(2, 'assistant', 'All **done**.'),
    ],
    actions: [snapshot('answer', 1, 'All **done**.')],
    shape: 'user | thinking interim',
  },
  {
    name: 'the stored transcript holds the closed block, the snapshot has it and the open one',
    stored: [message(0, 'user', 'go'), storedThinking(1, 'Plan it.')],
    actions: [snapshot('thinking', 0, 'Plan it.', false), snapshot('answer', 1, 'Writing now')],
    shape: 'user | thinking interim',
  },
  {
    name: 'the stored read got ahead of the snapshot by a closed block: shown once',
    stored: [
      message(0, 'user', 'go'),
      storedThinking(1, 'Plan it.'),
      message(2, 'assistant', 'Said so far.'),
    ],
    actions: [snapshot('thinking', 0, 'Plan it.', false)],
    shape: 'user | thinking interim',
  },
  {
    name: 'the stored read got ahead of the open block, whose live copy is still its start',
    stored: [
      message(0, 'user', 'go'),
      storedThinking(1, 'Plan it.'),
      message(2, 'assistant', 'All **done**.'),
    ],
    actions: [snapshot('thinking', 0, 'Plan it.', false), snapshot('answer', 1, 'All **do')],
    shape: 'user | thinking interim',
  },
  {
    name: 'a message sent into the turn sits between the stored blocks: the snapshot of the whole turn shows once',
    stored: [
      message(0, 'user', 'go'),
      storedThinking(1, 'Plan it.'),
      message(2, 'user', 'also this', true),
      message(3, 'assistant', 'Said so far.'),
    ],
    actions: [
      snapshot('thinking', 0, 'Plan it.', false),
      snapshot('answer', 1, 'Said so far.', false),
    ],
    shape: 'user | thinking | user | interim',
  },
  {
    name: 'a block of only whitespace, which the transcript leaves out, does not break the match',
    stored: [
      message(0, 'user', 'go'),
      storedThinking(1, 'Plan it.'),
      message(2, 'assistant', 'Said so far.'),
    ],
    actions: [
      snapshot('thinking', 0, 'Plan it.', false),
      snapshot('answer', 1, '\n\n', false),
      snapshot('answer', 2, 'Said so far.', false),
    ],
    shape: 'user | thinking interim',
  },
  {
    name: 'the stored thinking is also the snapshot of the open thinking block: shown once',
    stored: [message(0, 'user', 'go'), storedThinking(1, 'Plan it.')],
    actions: [snapshot('thinking', 0, 'Plan it.')],
    shape: 'user | thinking',
  },
];
test.each(storedCases)('$name', ({ stored, actions, shape }) => {
  expect(shapeOf(stored, fold(actions))).toBe(shape);
});
