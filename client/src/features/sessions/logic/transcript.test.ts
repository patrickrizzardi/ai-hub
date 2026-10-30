import { expect, test } from 'bun:test';

import type { SessionTreeEntry, TranscriptMessage } from '../api/types';
import type { LiveSession } from './live';
import { emptyLive } from './live';
import type { Entry } from './transcript';
import { assembleTranscript } from './transcript';

const message = (
  index: number,
  role: 'user' | 'assistant',
  text: string,
  at: string,
  extra: Partial<TranscriptMessage> = {},
): TranscriptMessage => ({
  index,
  role,
  text,
  timestamp: at,
  midTurn: false,
  rulesAdded: false,
  interrupted: false,
  fromHub: false,
  ...extra,
});

const child = (id: string, createdAt: string): SessionTreeEntry =>
  ({ id, createdAt, parentSessionId: 's1' }) as SessionTreeEntry;

/** The part kinds of each agent turn, and "user:<who>" for each of your messages. */
const shape = (entries: ReadonlyArray<Entry>): Array<Array<string> | string> =>
  entries.map((entry) =>
    entry.kind === 'user' ? `user:${entry.who}` : entry.parts.map((part) => part.kind),
  );

const stored = [
  message(0, 'user', 'Build it', '2026-10-30T12:00:00Z'),
  message(1, 'assistant', 'Reading the plan', '2026-10-30T12:00:05Z'),
  message(2, 'assistant', 'Both are running', '2026-10-30T12:00:30Z'),
  message(3, 'user', 'Report in', '2026-10-30T12:01:00Z', { fromHub: true }),
];

// Bug: every stored answer block renders as a full final answer, or the closing block is demoted to narration, or a hub report reads as something you typed. Tier: High (the transcript's interim-versus-final rule).
test('the last block of a turn is its answer, earlier blocks narration, a hub report says so', () => {
  const entries = assembleTranscript({
    messages: stored,
    live: emptyLive,
    children: [],
    dispatcher: null,
  });
  expect(shape(entries)).toEqual(['user:You', ['interim', 'final'], 'user:Hub']);
});

// Bug: a dispatch card lands at the bottom of the chat after a reload instead of where the dispatch happened. Tier: High (placement by creation time; the transcript has no dispatch events).
test('a card with no live dispatch sits after the stored message written before its session', () => {
  const entries = assembleTranscript({
    messages: stored,
    live: emptyLive,
    children: [child('c1', '2026-10-30T12:00:10Z'), child('c2', '2026-10-30T12:00:12Z')],
    dispatcher: null,
  });
  expect(shape(entries)[1]).toEqual(['interim', 'dispatch', 'dispatch', 'final']);
  const turn = entries[1];
  expect(
    turn?.kind === 'agent' && turn.parts.flatMap((p) => (p.kind === 'dispatch' ? [p.childId] : [])),
  ).toEqual(['c1', 'c2']);
});

// Bug: a stop notice kept past the reload floats to the bottom, below messages from later turns. Tier: High (anchored live items slot between stored messages).
test('a kept notice sits before the message at its anchor, and the streaming block is not final', () => {
  const live: LiveSession = {
    ...emptyLive,
    open: true,
    items: [
      {
        kind: 'notice',
        key: 'n',
        turn: 0,
        tone: 'warn',
        text: 'stopped',
        keep: true,
        at: 0,
        anchor: 3,
      },
      { kind: 'answer', key: 'a', turn: 1, block: 0, text: 'typing…', at: 0, cut: null },
    ],
  };
  const entries = assembleTranscript({ messages: stored, live, children: [], dispatcher: null });
  expect(shape(entries)).toEqual([
    'user:You',
    ['interim', 'final', 'notice'],
    'user:Hub',
    ['final'],
  ]);
  const last = entries.at(-1);
  expect(last?.kind === 'agent' && last.parts[0]).toMatchObject({ kind: 'final', streaming: true });
});
