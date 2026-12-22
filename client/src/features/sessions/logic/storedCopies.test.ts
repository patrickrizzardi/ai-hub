import { expect, test } from 'bun:test';

import type { SessionEvent, TranscriptEntry } from '../api/types';
import type { LiveAction, LiveSession } from './live';
import { emptyLive, liveReducer } from './live';
import type { Block } from './storedCopies';
import { storedCopyCount } from './storedCopies';
import { assembleTranscript } from './transcript';

const thinking = (text: string): Block => ({ kind: 'thinking', text });
const say = (text: string): Block => ({ kind: 'say', text });

// Bug: a page that reads the transcript mid-turn draws a block twice (its stored copy and its live one), or drops a live block the transcript does not hold. Tier: High (the seam between the two sources is a pure function).
test.each([
  {
    name: 'the live copy began after everything stored',
    stored: [thinking('plan'), say('narration')],
    live: [thinking('check'), say('answer')],
    copies: 0,
  },
  {
    name: 'the live copy shares its first block with the last stored one',
    stored: [thinking('plan'), thinking('check'), say('answer')],
    live: [thinking('check'), say('answer')],
    copies: 2,
  },
  {
    name: 'the live copy joined its first block mid-way, so it is only the end of the stored one',
    stored: [thinking('plan'), say('Final answer, written whole')],
    live: [say('written whole')],
    copies: 1,
  },
  {
    name: 'only the first live block may be a fragment: a later block must say the same thing',
    stored: [thinking('plan'), say('Final answer')],
    live: [thinking('plan'), say('answer')],
    copies: 0,
  },
  {
    name: 'a block of another kind with the same words is not a copy',
    stored: [thinking('done')],
    live: [say('done')],
    copies: 0,
  },
  {
    name: 'live blocks past the stored ones stay: only the head is shared',
    stored: [thinking('plan'), say('step one')],
    live: [say('step one'), thinking('next'), say('step two')],
    copies: 1,
  },
  {
    name: 'a live block with no words matches nothing',
    stored: [say('answer')],
    live: [say('  ')],
    copies: 0,
  },
  {
    name: 'the live copy is the whole turn and the transcript is behind it',
    stored: [thinking('plan')],
    live: [thinking('plan'), say('written so far')],
    copies: 1,
  },
  {
    name: 'the live copy is the whole turn and the transcript is ahead of it by a block',
    stored: [thinking('plan'), say('written so far')],
    live: [thinking('plan')],
    copies: 1,
  },
  {
    name: "the live copy's last block is the start of its stored block",
    stored: [thinking('plan'), say('All done.')],
    live: [thinking('plan'), say('All do')],
    copies: 2,
  },
  {
    name: 'a block that merely repeats an earlier stored one is no copy once the rest differs',
    stored: [say('Yes.'), thinking('plan'), say('later')],
    live: [say('Yes.'), thinking('other')],
    copies: 0,
  },
  {
    name: 'nothing live, or nothing stored',
    stored: [],
    live: [say('answer')],
    copies: 0,
  },
])('$name', ({ stored, live, copies }) => {
  expect(storedCopyCount(stored, live)).toBe(copies);
});

const entry = (index: number): TranscriptEntry => {
  const turn: Array<TranscriptEntry> = [
    {
      type: 'message',
      index: 0,
      role: 'user',
      text: 'go',
      timestamp: '2026-11-26T10:00:00Z',
      midTurn: false,
      rulesAdded: false,
      interrupted: false,
      fromHub: false,
    },
    { type: 'thinking', index: 1, text: 'Plan it.', timestamp: '2026-11-26T10:00:01Z' },
    {
      type: 'toolUse',
      index: 2,
      id: 'call-1',
      name: 'Bash',
      label: 'ls',
      startedAt: '2026-11-26T10:00:02Z',
    },
    { type: 'toolResult', index: 3, id: 'call-1', ok: true, output: 'files', durationMs: 5 },
    { type: 'thinking', index: 4, text: 'Write it up.', timestamp: '2026-11-26T10:00:05Z' },
    {
      type: 'message',
      index: 5,
      role: 'assistant',
      text: 'All **done**.',
      timestamp: '2026-11-26T10:00:06Z',
      midTurn: false,
      rulesAdded: false,
      interrupted: false,
      fromHub: false,
    },
  ];
  const held = turn[index];
  if (held === undefined) {
    throw new Error(`no stored entry ${index}`);
  }
  return held;
};

const streamed = (event: Record<string, unknown>): LiveAction => ({
  type: 'event',
  event: { ...event, sessionId: 's1' } as SessionEvent,
  at: 1_000,
});

/** The socket's events for the turn above, in the order the server sends them. */
const events: ReadonlyArray<LiveAction> = [
  streamed({ type: 'thinking', block: 0, text: 'Plan it.' }),
  streamed({
    type: 'toolUse',
    id: 'call-1',
    name: 'Bash',
    label: 'ls',
    startedAt: '2026-11-26T10:00:02Z',
  }),
  streamed({ type: 'toolResult', id: 'call-1', ok: true, output: 'files', durationMs: 5 }),
  streamed({ type: 'thinking', block: 1, text: 'Write it up.' }),
  streamed({ type: 'answer', block: 2, text: 'All **done**.' }),
];

const turnShape = (
  stored: ReadonlyArray<TranscriptEntry>,
  live: LiveSession,
  active: boolean,
): string => {
  const [, turn] = assembleTranscript({
    messages: [...stored],
    live,
    children: [],
    questions: [],
    active,
    senderName: () => 'Agent',
  });
  return turn?.kind === 'agent' ? turn.parts.map((part) => part.kind).join(' ') : 'no turn';
};

const liveFrom = (first: number, last: number): LiveSession =>
  events.slice(first, last).reduce(liveReducer, {})['s1'] ?? emptyLive;

// Bug: after thinking and tool calls, a block is drawn twice or dropped when the page read the transcript mid-turn (opened or reloaded while the agent ran, or reconnected), depending on how the read and the live stream interleaved. The turn runs, so its last text is narration (B); a turn that is over shows it as the answer. Tier: High (the transcript's merge of stored and live entries, over every interleaving of a reload).
test.each([
  // stored up to entry, live events from the first to the last (exclusive)
  { name: 'all of it stored, the live copy began at the thinking', stored: 6, from: 0, to: 5 },
  { name: 'all of it stored, the live copy began at the last thinking', stored: 6, from: 3, to: 5 },
  { name: 'all of it stored, the live copy holds only the answer', stored: 6, from: 4, to: 5 },
  { name: 'the answer not stored yet, the live copy has it whole', stored: 5, from: 3, to: 5 },
  {
    name: 'the answer not stored yet, the live copy began at the answer',
    stored: 5,
    from: 4,
    to: 5,
  },
  { name: 'stored to the tool result, the live copy began after it', stored: 4, from: 3, to: 5 },
  { name: 'stored to the tool result, the live copy began at the tool', stored: 4, from: 1, to: 5 },
  { name: 'nothing live, a reload of a turn still running', stored: 6, from: 0, to: 0 },
])('a page that read the transcript mid-turn: $name', ({ stored, from, to }) => {
  const read = Array.from({ length: stored }, (_, index) => entry(index));
  expect(turnShape(read, liveFrom(from, to), true)).toBe('thinking tool thinking interim');
});

// Bug: the same stored turn, read after it is over, shows no answer, or draws a block twice. Tier: High (the answer is chosen once the turn has ended).
test('nothing live, as after a reload when the turn is over: the last text is the answer', () => {
  const read = Array.from({ length: 6 }, (_, index) => entry(index));
  expect(turnShape(read, emptyLive, false)).toBe('thinking tool thinking final');
});

// Bug: a turn you just sent drops its first words because the previous turn's last words, in the transcript, are the same ("Done."). Tier: High (the seam is matched only for a live copy that began mid-turn).
test("a turn you sent keeps its words even when they repeat the previous turn's last ones", () => {
  const previous: Array<TranscriptEntry> = [
    { ...entry(0), index: 0 },
    {
      type: 'message',
      index: 1,
      role: 'assistant',
      text: 'Done.',
      timestamp: '2026-11-26T09:00:00Z',
      midTurn: false,
      rulesAdded: false,
      interrupted: false,
      fromHub: false,
    },
  ];
  const sent: LiveAction = {
    type: 'sent',
    sessionId: 's1',
    text: 'again',
    busy: false,
    at: 0,
    order: 1,
    clientId: 'send-1',
  };
  const live =
    [sent, streamed({ type: 'answer', block: 0, text: 'Done.' })].reduce(liveReducer, {})['s1'] ??
    emptyLive;
  const entries = assembleTranscript({
    messages: previous,
    live,
    children: [],
    questions: [],
    active: true,
    senderName: () => 'Agent',
  });
  expect(
    entries.map((each) =>
      each.kind === 'user' ? 'user' : each.parts.map((part) => part.kind).join(' '),
    ),
  ).toEqual(['user', 'final', 'user', 'interim']);
});

const openingId = '11111111-1111-4111-8111-111111111111';
const midRunId = '22222222-2222-4222-8222-222222222222';
const dispatcherSays = 'Fix the dedupe bug in the session view.';
const rulesLine = 'Rules added to the message: Commit Standard Protocol';

const storedMessage = (
  index: number,
  text: string,
  extra: Partial<Extract<TranscriptEntry, { type: 'message' }>>,
): TranscriptEntry => ({
  type: 'message',
  index,
  role: 'user',
  text,
  timestamp: '2026-12-08T01:41:00Z',
  midTurn: false,
  rulesAdded: false,
  interrupted: false,
  fromHub: false,
  ...extra,
});

const bash = (index: number, id: string): TranscriptEntry => ({
  type: 'toolUse',
  index,
  id,
  name: 'Bash',
  label: 'bun run test',
  startedAt: '2026-12-08T01:41:30Z',
});

/** What a run stores while it is going: its opening message, thinking, a finished call, a running one. */
const storedRun: ReadonlyArray<TranscriptEntry> = [
  storedMessage(0, dispatcherSays, {
    id: openingId,
    rulesAdded: true,
    from: { kind: 'session', sessionId: 'boss' },
  }),
  { type: 'thinking', index: 1, text: 'Read the scout notes.', timestamp: '2026-12-08T01:41:02Z' },
  bash(2, 'call-1'),
  { type: 'toolResult', index: 3, id: 'call-1', ok: true, output: 'ok', durationMs: 900 },
  {
    type: 'thinking',
    index: 4,
    text: 'Write the failing test.',
    timestamp: '2026-12-08T01:41:20Z',
  },
  bash(5, 'call-2'),
];

/** The socket's events for that run, from the opening message on, in the order the server sends them. */
const runEvents: ReadonlyArray<LiveAction> = [
  streamed({
    type: 'messageDelivered',
    id: openingId,
    text: dispatcherSays,
    from: { kind: 'session', sessionId: 'boss' },
  }),
  streamed({
    type: 'rulesInjected',
    rules: [{ id: 1, name: 'Commit Standard Protocol' }],
    delivery: 'newTurn',
  }),
  streamed({ type: 'thinking', block: 0, text: 'Read the scout notes.' }),
  streamed({
    type: 'toolUse',
    id: 'call-1',
    name: 'Bash',
    label: 'bun run test',
    startedAt: '2026-12-08T01:41:30Z',
  }),
  streamed({ type: 'toolResult', id: 'call-1', ok: true, output: 'ok', durationMs: 900 }),
  streamed({ type: 'thinking', block: 1, text: 'Write the failing test.' }),
  streamed({
    type: 'toolUse',
    id: 'call-2',
    name: 'Bash',
    label: 'bun run test',
    startedAt: '2026-12-08T01:41:30Z',
  }),
];

/** Every row of the page, top to bottom, as "kind: words". */
const rowsOf = (stored: ReadonlyArray<TranscriptEntry>, live: LiveSession): Array<string> =>
  assembleTranscript({
    messages: [...stored],
    live,
    children: [],
    questions: [],
    active: true,
    senderName: () => 'Agent',
  }).flatMap((each) =>
    each.kind === 'user'
      ? [`user: ${each.text}`]
      : each.parts.map((part) =>
          part.kind === 'tool'
            ? `tool: ${part.call.id}`
            : `${part.kind}: ${'text' in part ? part.text : ''}`,
        ),
  );

const runOnce = [
  `user: ${dispatcherSays}`,
  `notice: ${rulesLine}`,
  'thinking: Read the scout notes.',
  'tool: call-1',
  'thinking: Write the failing test.',
  'tool: call-2',
];

// Bug (Chief saw it live): a page open from the start of a run shows the run twice once the stored transcript is read mid-run: the stored history, then a live copy of the run's opening (the dispatcher's message, its rules line, every thinking block) below it. Tier: Medium (a user flow through the merge of stored and live entries); the match is the message's id, not its text.
test('a stored read mid-run shows each message, rules line and thinking block once, in stored order', () => {
  const live = runEvents.reduce(liveReducer, {})['s1'] ?? emptyLive;
  expect(rowsOf(storedRun, live)).toEqual(runOnce);
});

// Bug: the same run shown twice after a reload or a socket reconnect mid-run. Reload: nothing live, only the transcript. Reconnect: the live copy is cleared and rebuilt from the join's blockSnapshots, which hold the turn's blocks and no message. Tier: Medium (the same merge, over how the page came to hold the run).
const storedRows: Array<string> = [
  `user: ${dispatcherSays}`,
  'thinking: Read the scout notes.',
  'tool: call-1',
  'thinking: Write the failing test.',
  'tool: call-2',
];

test.each([
  {
    name: 'reload, nothing live',
    events: [],
    expected: storedRows,
  },
  {
    name: 'reconnect, the join sent every block of the turn',
    events: [
      streamed({
        type: 'blockSnapshot',
        kind: 'thinking',
        block: 0,
        text: 'Read the scout notes.',
        open: false,
      }),
      streamed({
        type: 'blockSnapshot',
        kind: 'thinking',
        block: 1,
        text: 'Write the failing test.',
        open: false,
      }),
    ],
    expected: storedRows,
  },
])('a run still going, after a $name, shows once', ({ events: after, expected }) => {
  const live = after.reduce(liveReducer, {})['s1'] ?? emptyLive;
  expect(rowsOf(storedRun, live)).toEqual(expected);
});

// Bug: a message sent into the running turn shows twice (its live bubble and its stored copy, which the CLI keys by the message's id), or lands out of order against the thinking around it. Tier: Medium (the same merge, for a second message of the run).
test('a message sent mid-run shows once, at its stored place, with the blocks after it', () => {
  const stored: ReadonlyArray<TranscriptEntry> = [
    ...storedRun,
    storedMessage(6, 'Also check the phone width.', {
      id: midRunId,
      midTurn: true,
      from: { kind: 'user' },
    }),
    { type: 'thinking', index: 7, text: 'Phone width too.', timestamp: '2026-12-08T01:42:00Z' },
  ];
  const live =
    [
      ...runEvents,
      streamed({ type: 'messageDelivered', id: midRunId, text: 'Also check the phone width.' }),
      streamed({ type: 'thinking', block: 2, text: 'Phone width too.' }),
      streamed({ type: 'thinking', block: 3, text: 'Newest, not stored yet.' }),
    ].reduce(liveReducer, {})['s1'] ?? emptyLive;
  expect(rowsOf(stored, live)).toEqual([
    ...runOnce,
    'user: Also check the phone width.',
    'thinking: Phone width too.',
    'thinking: Newest, not stored yet.',
  ]);
});
