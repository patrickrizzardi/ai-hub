import { expect, test } from 'bun:test';

import type { TranscriptEntry } from '../api/types';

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
  type: 'message',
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

const senderName = (sessionId: string): string => (sessionId === 'boss' ? 'conductor' : 'Agent');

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
  message(3, 'user', 'Report in', '2026-10-30T12:01:00Z', { fromHub: true, from: { kind: 'hub' } }),
];

// Bug: every stored answer block renders as a full final answer, or the closing block is demoted to narration, or a hub report reads as something you typed. Tier: High (the transcript's interim-versus-final rule).
test('the last block of a turn is its answer, earlier blocks narration, a hub report says so', () => {
  const entries = assembleTranscript({
    messages: stored,
    live: emptyLive,
    children: [],
    active: false,
    senderName,
  });
  expect(shape(entries)).toEqual(['user:You', ['interim', 'final'], 'user:Hub']);
});

// Bug: a dispatch card lands at the bottom of the chat after a reload instead of where the dispatch happened. Tier: High (placement by creation time; the transcript has no dispatch events).
test('a card with no live dispatch sits after the stored message written before its session', () => {
  const entries = assembleTranscript({
    messages: stored,
    live: emptyLive,
    children: [child('c1', '2026-10-30T12:00:10Z'), child('c2', '2026-10-30T12:00:12Z')],
    active: false,
    senderName,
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
  const entries = assembleTranscript({
    messages: stored,
    live,
    children: [],
    active: false,
    senderName,
  });
  expect(shape(entries)).toEqual([
    'user:You',
    ['interim', 'final', 'notice'],
    'user:Hub',
    ['final'],
  ]);
  const last = entries.at(-1);
  expect(last?.kind === 'agent' && last.parts[0]).toMatchObject({ kind: 'final', streaming: true });
});

const call = (index: number, id: string, name = 'Bash'): TranscriptEntry => ({
  type: 'toolUse',
  index,
  id,
  name,
  label: `${name} step`,
  startedAt: '2026-10-30T12:00:10Z',
});
const outcome = (index: number, id: string, childSessionId?: string): TranscriptEntry => ({
  type: 'toolResult',
  index,
  id,
  ok: true,
  output: 'out',
  durationMs: 1_000,
  ...(childSessionId === undefined ? {} : { childSessionId }),
});

// Bug: a result stored on a later page than its call leaves the call "running" for good, or a dispatch call renders as a plain row beside a second, time-placed card for its session. Tier: High (pairing by id and card linking; the transcript is paged).
test('a result pairs with its call across the entries held, and a dispatch result becomes its session card', () => {
  const entries = assembleTranscript({
    messages: [
      message(0, 'user', 'Go', '2026-10-30T12:00:00Z'),
      call(1, 'a'),
      call(2, 'd', 'mcp__hub__dispatch_agent'),
      outcome(3, 'a'),
      outcome(4, 'd', 'c1'),
    ],
    live: emptyLive,
    children: [child('c1', '2026-10-30T12:00:11Z')],
    active: false,
    senderName,
  });
  expect(shape(entries)).toEqual(['user:You', ['tool', 'dispatch']]);
  const [, agent] = entries;
  expect(agent?.kind === 'agent' && agent.parts[0]).toMatchObject({
    kind: 'tool',
    call: { id: 'a', result: { ok: true } },
  });
  expect(agent?.kind === 'agent' && agent.parts[1]).toMatchObject({
    kind: 'dispatch',
    childId: 'c1',
  });
});

// Bug: a message from another agent is labelled with a guess (the dispatcher) instead of the sender the transcript names, or by name alone, so a brief, a report and a later message all read alike. Tier: High (the sender label is read from `from`).
test('a user message is labelled by its sender and what it is: a brief, a message, a report', () => {
  const fromBoss = { from: { kind: 'session', sessionId: 'boss' } } as const;
  const labels = (messages: ReadonlyArray<TranscriptMessage>): ReturnType<typeof shape> =>
    shape(
      assembleTranscript({ messages, live: emptyLive, children: [], active: false, senderName }),
    );
  // a session you started: you, the hub, then other agents' messages, never a brief
  expect(
    labels([
      message(0, 'user', 'a', '2026-10-30T12:00:00Z', { from: { kind: 'user' } }),
      message(1, 'user', 'b', '2026-10-30T12:00:01Z', { from: { kind: 'hub' } }),
      message(2, 'user', 'c', '2026-10-30T12:00:02Z', fromBoss),
      message(3, 'user', 'd', '2026-10-30T12:00:03Z', {
        from: { kind: 'session', sessionId: 'gone' },
      }),
      message(4, 'user', 'e', '2026-10-30T12:00:04Z', { ...fromBoss, fromHub: true }),
    ]),
  ).toEqual([
    'user:You',
    'user:Hub',
    'user:Message from conductor',
    'user:Message from Agent',
    'user:Report from conductor',
  ]);
  // a dispatched session: its first message is the brief it was given, the next ones are not
  expect(
    labels([
      message(0, 'user', 'do it', '2026-10-30T12:00:00Z', fromBoss),
      message(1, 'assistant', 'done', '2026-10-30T12:00:05Z'),
      message(2, 'user', 'and this', '2026-10-30T12:00:06Z', fromBoss),
    ]),
  ).toEqual(['user:Brief from conductor', ['final'], 'user:Message from conductor']);
});

// Bug: a session continued by a later dispatch gets a second card, or a turn's time and tokens land on another turn's answer. Tier: High (card linking by first call; stats bind to the answer they were measured for).
test('a child session keeps one card, and turn figures go only to their own answer', () => {
  const entries = assembleTranscript({
    messages: [
      message(0, 'user', 'Go', '2026-10-30T12:00:00Z'),
      call(1, 'd1', 'mcp__hub__dispatch_agent'),
      outcome(2, 'd1', 'c1'),
      call(3, 'd2', 'mcp__hub__dispatch_agent'),
      outcome(4, 'd2', 'c1'),
      message(5, 'assistant', 'First answer', '2026-10-30T12:00:20Z'),
      message(6, 'user', 'Again', '2026-10-30T12:01:00Z'),
      message(7, 'assistant', 'Second answer', '2026-10-30T12:01:05Z'),
    ],
    live: {
      ...emptyLive,
      // figures measured for "First answer", anchored after the second turn: they must not attach
      items: [
        {
          kind: 'stats',
          key: 'k',
          turn: 0,
          durationMs: 9_000,
          tokens: 5,
          finalText: 'First answer',
          anchor: 8,
        },
      ],
    },
    children: [child('c1', '2026-10-30T12:00:11Z')],
    active: false,
    senderName,
  });
  const agent = entries.find((entry) => entry.kind === 'agent');
  expect(agent?.kind === 'agent' && agent.parts.map((part) => part.kind)).toEqual([
    'dispatch',
    'tool',
    'final',
  ]);
  const last = entries.at(-1);
  expect(last?.kind === 'agent' && last.parts[0]).toMatchObject({
    kind: 'final',
    text: 'Second answer',
  });
  expect(last?.kind === 'agent' && last.parts[0]).not.toHaveProperty('stats');
});
