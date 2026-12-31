import { expect, test } from 'bun:test';

import type { TranscriptEntry } from '../api/types';

import type { SessionTreeEntry, TranscriptMessage } from '../api/types';
import type { SessionEvent } from '../api/types';
import type { LiveAction, LiveSession } from './live';
import { emptyLive, liveReducer } from './live';
import { sessionFile } from '../testRoutes';
import type { Entry } from './transcript';
import { flattenEntries } from './rows';
import { assembleTranscript } from './transcript';
import { segmentsOf, summaryOf } from './turns';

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

test('High: the last block of a turn is its answer, earlier blocks narration, a hub report says so (bug: every stored answer block renders as a full final answer, or the closing block is demoted to narration, or a hub report reads as something you typed)', () => {
  const entries = assembleTranscript({
    messages: stored,
    live: emptyLive,
    children: [],
    questions: [],
    active: false,
    senderName,
  });
  expect(shape(entries)).toEqual(['user:You', ['interim', 'final'], 'user:Hub']);
});

test('High: a card with no live dispatch sits after the stored message written before its session (bug: a dispatch card lands at the bottom of the chat after a reload instead of where the dispatch happened)', () => {
  const entries = assembleTranscript({
    messages: stored,
    live: emptyLive,
    children: [child('c1', '2026-10-30T12:00:10Z'), child('c2', '2026-10-30T12:00:12Z')],
    questions: [],
    active: false,
    senderName,
  });
  expect(shape(entries)[1]).toEqual(['interim', 'dispatch', 'dispatch', 'final']);
  const turn = entries[1];
  expect(
    turn?.kind === 'agent' && turn.parts.flatMap((p) => (p.kind === 'dispatch' ? [p.childId] : [])),
  ).toEqual(['c1', 'c2']);
});

test('High: a kept notice sits before the message at its anchor, and the streaming block is narration (bug: a stop notice kept past the reload floats to the bottom, below messages from later turns. B: the turn still streaming has no answer yet, so its text is narration)', () => {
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
    questions: [],
    active: false,
    senderName,
  });
  expect(shape(entries)).toEqual([
    'user:You',
    ['interim', 'final', 'notice'],
    'user:Hub',
    ['interim'],
  ]);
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

test('High: a result pairs with its call across the entries held, and a dispatch result becomes its session card (bug: a result stored on a later page than its call leaves the call "running" for good, or a dispatch call renders as a plain row beside a second, time-placed card for its session)', () => {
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
    questions: [],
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

test('High: a user message is labelled by its sender: you, the hub, or a message from the sending session (bug: a message from another agent is labelled with a guess (the dispatcher) instead of the sender the transcript names, or by the bare name, which does not say it is a message)', () => {
  const entries = assembleTranscript({
    messages: [
      message(0, 'user', 'a', '2026-10-30T12:00:00Z', { from: { kind: 'user' } }),
      message(1, 'user', 'b', '2026-10-30T12:00:01Z', { from: { kind: 'hub' } }),
      message(2, 'user', 'c', '2026-10-30T12:00:02Z', {
        from: { kind: 'session', sessionId: 'boss' },
      }),
      message(3, 'user', 'd', '2026-10-30T12:00:03Z', {
        from: { kind: 'session', sessionId: 'gone' },
      }),
    ],
    live: emptyLive,
    children: [],
    questions: [],
    active: false,
    senderName,
  });
  expect(shape(entries)).toEqual([
    'user:You',
    'user:Hub',
    'user:Message from conductor',
    'user:Message from Agent',
  ]);
});

test("High: a child session keeps one card, and turn figures go only to their own answer (bug: a session continued by a later dispatch gets a second card, or a turn's time and tokens land on another turn's answer)", () => {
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
    questions: [],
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

const thought = (index: number, text: string): TranscriptEntry => ({
  type: 'thinking',
  index,
  text,
  timestamp: '2026-10-30T12:00:02Z',
});

/** One session's live state after these socket events, the way the page folds them. */
const liveAfter = (...actions: Array<LiveAction>): LiveSession =>
  actions.reduce(liveReducer, {})['s1'] ?? emptyLive;
const streamed = (event: Record<string, unknown>, at: number): LiveAction => ({
  type: 'event',
  event: { ...event, sessionId: 's1' } as SessionEvent,
  at,
});

test("High: stored thinking is a thinking part with no time, and thinking seen live shows once after settle (bug: stored thinking is dropped from a reload or a finished agent's pane, gets a made-up time, or shows twice when the turn that streamed it is settled and the transcript re-read)", () => {
  const answered = [
    message(0, 'user', 'Go', '2026-10-30T12:00:00Z'),
    thought(1, 'Plan the split.'),
    message(2, 'assistant', 'Split in two', '2026-10-30T12:00:05Z'),
  ];
  const reloaded = assembleTranscript({
    messages: answered,
    live: emptyLive,
    children: [],
    questions: [],
    active: false,
    senderName,
  });
  expect(shape(reloaded)).toEqual(['user:You', ['thinking', 'final']]);
  const [, turn] = reloaded;
  expect(turn?.kind === 'agent' && turn.parts[0]).toEqual({
    kind: 'thinking',
    key: 'm1',
    text: 'Plan the split.',
  });

  // the same turn streamed live, then settled once the transcript holds it
  const live = liveAfter(
    streamed({ type: 'thinking', block: 0, text: 'Plan the split.' }, 1_000),
    streamed({ type: 'answer', block: 1, text: 'Split in two' }, 4_000),
    streamed(
      {
        type: 'turnEnd',
        resultUuid: 'r',
        isError: false,
        cancelled: false,
        terminalReason: null,
        undelivered: [],
        durationMs: 5_000,
        inputTokens: 10,
        outputTokens: 20,
      },
      5_000,
    ),
    { type: 'settle', sessionId: 's1', through: 1, total: answered.length, generation: 0 },
  );
  const settled = assembleTranscript({
    messages: answered,
    live,
    children: [],
    questions: [],
    active: false,
    senderName,
  });
  expect(shape(settled)).toEqual(['user:You', ['thinking', 'final']]);
});

test('Medium: a live hub message takes the forwarded images whose messageId is its id (bug: a forwarded image shows under its hub message only after the page reloads, since the live message carries no images)', () => {
  const forward = {
    id: '11111111-1111-4111-8111-111111111111',
    sessionId: 's1',
    source: 'forward',
    name: 'chart.png',
    mime: 'image/png',
    bytes: 1,
    width: 1,
    height: 1,
    path: null,
    messageId: 'm-hub',
    forwardedFromImageId: null,
    forwardedBySessionId: 'boss',
    forwardedByAgentName: 'conductor',
    createdAt: '2026-10-30T12:02:00Z',
  } as const;
  const live: LiveSession = {
    ...emptyLive,
    items: [
      {
        kind: 'user',
        key: 'u',
        turn: 0,
        text: 'conductor forwarded chart.png',
        at: 0,
        id: 'm-hub',
        from: { kind: 'hub' },
      },
      { kind: 'user', key: 'v', turn: 0, text: 'other', at: 0, id: 'm-other' },
    ],
  };
  const entries = assembleTranscript({
    messages: [],
    live,
    children: [],
    questions: [],
    active: true,
    senderName,
    forwards: [forward],
  });
  expect(entries.map((entry) => (entry.kind === 'user' ? entry.images.length : -1))).toEqual([
    1, 0,
  ]);
});

test.each([
  {
    name: 'a child no call names, created after the answer, still running',
    childAt: '2026-10-30T12:05:00Z',
    expected: ['thinking', 'tool', 'thinking', 'final', 'dispatch'],
  },
  {
    name: 'a child no call names, created between the call and the answer',
    childAt: '2026-10-30T12:00:11Z',
    expected: ['thinking', 'tool', 'dispatch', 'thinking', 'final'],
  },
  {
    name: 'a child no call names, created before everything stored',
    childAt: '2026-10-30T11:00:00Z',
    expected: ['dispatch', 'thinking', 'tool', 'thinking', 'final'],
  },
])(
  'High: a time-placed card never takes the answer’s place: $name (bug: after a reload of a finished turn, the answer shows as dim unformatted narration under its Thinking row when a card the page placed by time (a child session no dispatch call names, such as a consultant, a verifier or a continued session, created after the answer) lands after it, while the child is still running or once it has finished)',
  ({ childAt, expected }) => {
    const [turn] = assembleTranscript({
      messages: [
        message(0, 'user', 'Go', '2026-10-30T12:00:00Z'),
        thought(1, 'Plan it.'),
        call(2, 'c1'),
        outcome(3, 'c1'),
        { type: 'thinking', index: 4, text: 'Write it up.', timestamp: '2026-10-30T12:00:20Z' },
        message(5, 'assistant', 'All **done**.', '2026-10-30T12:00:30Z'),
      ],
      live: emptyLive,
      children: [child('kid', childAt)],
      questions: [],
      active: false,
      senderName,
    }).slice(1);
    expect(turn?.kind === 'agent' && turn.parts.map((part) => part.kind)).toEqual([...expected]);
  },
);

const hubCall = (index: number, id: string): TranscriptEntry => ({
  type: 'toolUse',
  index,
  id,
  name: 'mcp__hub__update_task',
  label: 'update_task',
  startedAt: '2026-10-30T12:00:20Z',
});
const answerWords = (index: number, text: string): TranscriptEntry =>
  message(index, 'assistant', text, `2026-10-30T12:00:${10 + index}Z`);
const hubTurn = (tail: ReadonlyArray<TranscriptEntry>): Array<TranscriptEntry> => [
  message(0, 'user', 'Go', '2026-10-30T12:00:00Z'),
  thought(1, 'Plan it.'),
  answerWords(2, 'All **done**.'),
  ...tail,
];
const partKinds = (messages: Array<TranscriptEntry>, live: LiveSession, active: boolean) => {
  const [, turn] = assembleTranscript({
    messages,
    live,
    children: [],
    questions: [],
    active,
    senderName,
  });
  return turn?.kind === 'agent' ? turn.parts.map((part) => part.kind) : [];
};

test.each([
  {
    name: 'a reload before the call is stored',
    tail: [],
    expected: ['thinking', 'final'],
  },
  {
    name: 'a reload with the call stored and no result yet',
    tail: [hubCall(3, 'u1')],
    expected: ['thinking', 'final', 'tool'],
  },
  {
    name: 'a reload of the finished turn',
    tail: [hubCall(3, 'u1'), outcome(4, 'u1')],
    expected: ['thinking', 'final', 'tool'],
  },
  {
    name: 'thinking after the answer, then the call',
    tail: [thought(3, 'Update the card.'), hubCall(4, 'u1'), outcome(5, 'u1')],
    expected: ['thinking', 'final', 'thinking', 'tool'],
  },
  {
    name: 'a short text after the call takes over; the first is narration',
    tail: [hubCall(3, 'u1'), outcome(4, 'u1'), answerWords(5, 'Done.')],
    expected: ['thinking', 'interim', 'tool', 'final'],
  },
])(
  'High: the turn’s last text stays its answer when calls follow it: $name (bug: an answer that was formatted turns into dim plain narration under its Thinking row once the agent calls a tool after it in the same turn (a hub tool such as update_task), on a reload as well as live)',
  ({ tail, expected }) => {
    expect(partKinds(hubTurn(tail), emptyLive, false)).toEqual([...expected]);
  },
);

const turnEnd = streamed(
  {
    type: 'turnEnd',
    resultUuid: 'r',
    isError: false,
    cancelled: false,
    terminalReason: null,
    undelivered: [],
    durationMs: 5_000,
    inputTokens: 10,
    outputTokens: 20,
  },
  6_000,
);

test('High: live, no text switches while the turn runs, and the last text becomes the answer at its end (bug: live, the text drawn as the answer flips to plain narration when a call or later text arrives, and the footer shows on a block that is not the answer. B: nothing is the answer while the turn runs; the last text becomes it at turn end, and an earlier text never flips)', () => {
  const sent: LiveAction = {
    type: 'sent',
    sessionId: 's1',
    text: 'Go',
    busy: false,
    at: 0,
    order: 1,
    clientId: 'send-1',
  };
  const events = [
    streamed({ type: 'thinking', block: 0, text: 'Plan it.' }, 1_000),
    streamed({ type: 'answer', block: 1, text: 'All **done**.' }, 2_000),
    streamed(
      {
        type: 'toolUse',
        id: 'u1',
        name: 'mcp__hub__update_task',
        label: 'update_task',
        startedAt: '2026-10-30T12:00:20Z',
      },
      3_000,
    ),
    streamed({ type: 'toolResult', id: 'u1', ok: true, output: 'ok', durationMs: 5 }, 4_000),
    streamed({ type: 'answer', block: 2, text: 'Done.' }, 5_000),
  ];
  const kindsAfter = (count: number, ended = false): Array<string> => {
    const live = liveAfter(sent, ...events.slice(0, count), ...(ended ? [turnEnd] : []));
    return partKinds([], live, !ended);
  };
  expect(kindsAfter(2)).toEqual(['thinking', 'interim']);
  expect(kindsAfter(3)).toEqual(['thinking', 'interim', 'tool']);
  expect(kindsAfter(4)).toEqual(['thinking', 'interim', 'tool']);
  expect(kindsAfter(5)).toEqual(['thinking', 'interim', 'tool', 'interim']);
  // the turn ends: the text after the call is the answer, the first stays narration
  expect(kindsAfter(5, true)).toEqual(['thinking', 'interim', 'tool', 'final']);
  // an answer followed by a call stays the answer once the turn has ended
  expect(kindsAfter(4, true)).toEqual(['thinking', 'final', 'tool']);
});

test("High: words before a named dispatch card are the turn’s answer when no text follows (bug: a turn's own call or a named dispatch card after its words must not hide them from being the answer when nothing follows)", () => {
  expect(
    partKinds(
      [
        message(0, 'user', 'Go', '2026-10-30T12:00:00Z'),
        message(1, 'assistant', 'Dispatched the work', '2026-10-30T12:00:05Z'),
        call(2, 'd1', 'mcp__hub__dispatch_agent'),
        outcome(3, 'd1', 'kid'),
      ],
      emptyLive,
      false,
    ),
  ).toEqual(['final', 'dispatch']);
});

const twoTurns = (tail: ReadonlyArray<TranscriptEntry>): Array<TranscriptEntry> => [
  message(0, 'user', 'First', '2026-10-30T12:00:00Z'),
  answerWords(1, 'Reading **it**'),
  answerWords(2, 'First done'),
  message(3, 'user', 'Second', '2026-10-30T12:01:00Z'),
  ...tail,
];

test.each([
  {
    name: 'a reload of a running turn: all text is narration',
    messages: hubTurn([]),
    live: emptyLive,
    active: true,
    expected: ['thinking', 'interim'],
  },
  {
    name: 'a reload of a running turn with a call after its text: still narration',
    messages: hubTurn([hubCall(3, 'u1')]),
    live: emptyLive,
    active: true,
    expected: ['thinking', 'interim', 'tool'],
  },
  {
    name: 'a reload of a finished turn: the last text is the answer',
    messages: hubTurn([]),
    live: emptyLive,
    active: false,
    expected: ['thinking', 'final'],
  },
  {
    name: 'a reload of a finished turn with a call after its text: the text is still the answer',
    messages: hubTurn([hubCall(3, 'u1'), outcome(4, 'u1')]),
    live: emptyLive,
    active: false,
    expected: ['thinking', 'final', 'tool'],
  },
  {
    name: 'a turn running live over the same stored words: narration, like the reload',
    messages: hubTurn([]),
    live: { ...emptyLive, open: true },
    active: true,
    expected: ['thinking', 'interim'],
  },
  {
    name: 'a turn the live stream knows has ended, before the session reads idle: the answer',
    messages: hubTurn([]),
    live: { ...emptyLive, open: false },
    active: false,
    expected: ['thinking', 'final'],
  },
])(
  'High: the answer is chosen at turn end: $name (bug: the answer is chosen from position alone, so a turn still running shows a formatted answer with a footer that then turns into narration, a reload of a running turn disagrees with the live view, or finishing a turn leaves it without an answer)',
  ({ messages, live, active, expected }) => {
    expect(partKinds(messages, live, active)).toEqual([...expected]);
  },
);

test.each([
  { name: 'the second turn has written text', tail: [answerWords(4, 'Thinking **aloud**')] },
  { name: 'the second turn has only a call so far', tail: [hubCall(4, 'u1')] },
  { name: 'the second turn has nothing yet', tail: [] },
])(
  "High: an earlier turn keeps its answer while a later turn runs: $name (bug: while the second turn runs, the first turn's closing text loses its answer and footer (only the running turn, the last, may go without one))",
  ({ tail }) => {
    const entries = assembleTranscript({
      messages: twoTurns(tail),
      live: emptyLive,
      children: [],
      questions: [],
      active: true,
      senderName,
    });
    expect(shape(entries)[1]).toEqual(['interim', 'final']);
    const second = shape(entries)[3];
    expect(Array.isArray(second) && second.includes('final')).toBe(false);
  },
);

test("High: live, the turn’s figures go to the answer once the turn has ended, and not before (bug: a turn's time and tokens are lost or land on the wrong text when the turn ends after its text was drawn as narration)", () => {
  const sent: LiveAction = {
    type: 'sent',
    sessionId: 's1',
    text: 'Go',
    busy: false,
    at: 0,
    order: 1,
    clientId: 'send-1',
  };
  const answered = streamed({ type: 'answer', block: 0, text: 'All **done**.' }, 2_000);
  const turnOf = (live: LiveSession, active: boolean) => {
    const [, turn] = assembleTranscript({
      messages: [],
      live,
      children: [],
      questions: [],
      active,
      senderName,
    });
    return turn?.kind === 'agent' ? turn.parts : [];
  };
  expect(turnOf(liveAfter(sent, answered), true)).toMatchObject([{ kind: 'interim' }]);
  expect(turnOf(liveAfter(sent, answered, turnEnd), false)).toMatchObject([
    { kind: 'final', text: 'All **done**.', stats: { durationMs: 5_000, tokens: 30 } },
  ]);
});

test('High: live, an answer a finished run closed stays the answer when the agent resumes the turn (bug: an answer a run closed turns back into quoted narration while the agent resumes the same turn with a new call or text (no message of yours between), and stays narration once more text follows)', () => {
  const sent: LiveAction = {
    type: 'sent',
    sessionId: 's1',
    text: 'Go',
    busy: false,
    at: 0,
    order: 1,
    clientId: 'send-1',
  };
  const firstRun = [
    sent,
    streamed({ type: 'answer', block: 0, text: 'Looking **now**.' }, 1_000),
    streamed({ type: 'answer', block: 1, text: 'All **done**.' }, 2_000),
    turnEnd,
  ];
  const resumedCall = streamed(
    {
      type: 'toolUse',
      id: 'u2',
      name: 'Bash',
      label: 'Bash',
      startedAt: '2026-10-30T12:00:40Z',
    },
    7_000,
  );
  const resumedText = streamed({ type: 'answer', block: 0, text: 'One more thing.' }, 8_000);
  const settled: LiveAction = {
    type: 'settle',
    sessionId: 's1',
    through: 1,
    total: 3,
    generation: 0,
  };
  const storedFirstRun = [
    message(0, 'user', 'Go', '2026-10-30T12:00:00Z'),
    message(1, 'assistant', 'Looking **now**.', '2026-10-30T12:00:10Z'),
    message(2, 'assistant', 'All **done**.', '2026-10-30T12:00:20Z'),
  ];
  const kinds = (live: LiveSession, messages: Array<TranscriptEntry>, active: boolean) =>
    partKinds(messages, live, active);
  expect(kinds(liveAfter(...firstRun, resumedCall), [], true)).toEqual([
    'interim',
    'final',
    'tool',
  ]);
  expect(kinds(liveAfter(...firstRun, resumedCall, resumedText), [], true)).toEqual([
    'interim',
    'final',
    'tool',
    'interim',
  ]);
  expect(
    kinds(liveAfter(...firstRun, settled, resumedCall, resumedText), storedFirstRun, true),
  ).toEqual(['interim', 'final', 'tool', 'interim']);
});

test("Low: only the text a running turn is still writing is marked for the caret (bug: the frame's streaming caret is missing, or it stays on text a call has already followed, or on an ended turn. , kept small: which block of a running turn is still being written)", () => {
  const written = (live: LiveSession, active: boolean): Array<boolean> =>
    assembleTranscript({
      messages: [message(0, 'user', 'Go', '2026-10-30T12:00:00Z')],
      live,
      children: [],
      questions: [],
      active,
      senderName,
    }).flatMap((entry) =>
      entry.kind === 'agent'
        ? entry.parts.flatMap((part) => (part.kind === 'interim' ? [part.writing === true] : []))
        : [],
    );
  const typing: LiveSession = {
    ...emptyLive,
    open: true,
    activity: 'writing',
    items: [{ kind: 'answer', key: 'a', turn: 0, block: 0, text: 'typing…', at: 0, cut: null }],
  };
  expect(written(typing, true)).toEqual([true]);
  expect(written({ ...typing, activity: 'thinking' }, true)).toEqual([false]);
  expect(written({ ...typing, open: false, activity: null }, false)).toEqual([]);
});

test('Medium: a live message takes the session files whose messageId is its id, and its own files win (bug: a file attached to a message this page did not send (one shown live from the socket, its file announced by `fileAdded`) shows under its message only after a reload, since the live message carries no files; or a file shows under another message)', () => {
  const attached = sessionFile('88888888-8888-4888-8888-0000000000a1', { messageId: 'm-hub' });
  const own = sessionFile('88888888-8888-4888-8888-0000000000a2', { messageId: 'm-mine' });
  const elsewhere = sessionFile('88888888-8888-4888-8888-0000000000a3', { messageId: 'm-other' });
  const live: LiveSession = {
    ...emptyLive,
    items: [
      { kind: 'user', key: 'u', turn: 0, text: 'see attached', at: 0, id: 'm-hub' },
      { kind: 'user', key: 'v', turn: 0, text: 'mine', at: 0, id: 'm-mine', files: [attached] },
      { kind: 'user', key: 'w', turn: 0, text: 'no files', at: 0, id: 'm-none' },
    ],
  };
  const entries = assembleTranscript({
    messages: [],
    live,
    children: [],
    questions: [],
    active: true,
    senderName,
    sessionFiles: [attached, own, elsewhere],
  });
  expect(
    entries.map((entry) => (entry.kind === 'user' ? entry.files.map(({ id }) => id) : null)),
  ).toEqual([[attached.id], [attached.id], []]);
});

test('Medium: an agent-shared file shows as a files part right after its call, stored or live, never in a message (bug: a file the agent shared (share_file) is dropped, shows inside a message, or shows twice (live and stored))', () => {
  const shared = sessionFile('88888888-8888-4888-8888-0000000000b1', {
    source: 'agent',
    path: '/tmp/report.pdf',
  });
  const userUpload = sessionFile('88888888-8888-4888-8888-0000000000b2', { messageId: 'm-mine' });
  const storedEntries = assembleTranscript({
    messages: [
      message(0, 'user', 'Make the report', '2026-10-30T12:00:00Z'),
      call(1, 'c1', 'mcp__hub__share_file'),
      outcome(2, 'c1'),
      { type: 'file', index: 3, file: shared },
    ],
    live: emptyLive,
    children: [],
    questions: [],
    active: false,
    senderName,
    sessionFiles: [userUpload, shared],
  });
  expect(shape(storedEntries)).toEqual(['user:You', ['tool', 'files']]);
  expect(storedEntries[0]?.kind === 'user' && storedEntries[0].files).toEqual([]);
  const liveEntries = assembleTranscript({
    messages: [message(0, 'user', 'Make the report', '2026-10-30T12:00:00Z')],
    live: {
      ...emptyLive,
      items: [
        {
          kind: 'tool',
          key: 't',
          turn: 1,
          call: {
            id: 'c1',
            name: 'mcp__hub__share_file',
            label: 'share',
            startedAt: 0,
            result: null,
            over: false,
          },
        },
        { kind: 'file', key: 'f', turn: 1, file: shared },
      ],
    },
    children: [],
    questions: [],
    active: true,
    senderName,
  });
  expect(shape(liveEntries)).toEqual(['user:You', ['tool', 'files']]);
});

test('files shared one after another are one list, and only an agent file joins the live turn', () => {
  const first = sessionFile('88888888-8888-4888-8888-0000000000c1', { source: 'agent' });
  const second = sessionFile('88888888-8888-4888-8888-0000000000c2', { source: 'agent' });
  const forwarded = sessionFile('88888888-8888-4888-8888-0000000000c3', {
    source: 'forward',
    messageId: 'm-hub',
    forwardedByAgentName: 'Ada',
  });
  const added = liveAfter(
    ...[first, second, forwarded].map((file) => streamed({ type: 'fileAdded', file }, 0)),
  );
  const entries = assembleTranscript({
    messages: [],
    live: added,
    children: [],
    questions: [],
    active: true,
    senderName,
  });
  const parts = entries.flatMap((entry) => (entry.kind === 'agent' ? entry.parts : []));
  expect(parts.map((part) => part.kind === 'files' && part.files.map(({ id }) => id))).toEqual([
    [first.id, second.id],
  ]);
});

const openRowKeys = (
  messages: Array<TranscriptMessage | TranscriptEntry>,
  live: LiveSession,
): Array<string> =>
  flattenEntries(
    assembleTranscript({
      messages: messages as Array<TranscriptEntry>,
      live,
      children: [],
      questions: [],
      active: false,
      senderName,
    }),
    {
      compact: false,
      openTurns: new Set(['message-33333333-3333-4333-8333-333333333333/turn']),
      active: false,
    },
  ).map((row) => row.key);

test('Medium: a hub message keeps its row key from the live stream to the stored transcript (bug: a hub-started turn\'s row changes key when its message moves from the live stream to the stored transcript (a stop settles it), so the row remounts, its open state is lost, and the jump arrow counts a "new" row that was already there)', () => {
  const messageId = '22222222-2222-4222-8222-222222222222';
  const delivered = liveReducer(
    {},
    {
      type: 'event',
      at: 1_000,
      event: {
        type: 'messageDelivered',
        id: messageId,
        text: 'CI finished on PR 4',
        from: { kind: 'hub' },
        sessionId: 's1',
      } as SessionEvent,
    },
  )['s1'] as LiveSession;
  const turnKeys = (messages: Array<TranscriptMessage>, live: LiveSession): Array<string> =>
    flattenEntries(
      assembleTranscript({
        messages,
        live,
        children: [],
        questions: [],
        active: false,
        senderName,
      }),
      { compact: false, openTurns: new Set(), active: false },
    ).map((row) => row.key);

  const whileRunning = turnKeys([message(0, 'user', 'Start', '2026-10-30T12:00:00Z')], delivered);
  const afterStop = turnKeys(
    [
      message(0, 'user', 'Start', '2026-10-30T12:00:00Z'),
      message(1, 'user', 'CI finished on PR 4', '2026-10-30T12:01:00Z', {
        fromHub: true,
        from: { kind: 'hub' },
        id: messageId,
      }),
    ],
    emptyLive,
  );
  expect(whileRunning).toHaveLength(2);
  expect(afterStop).toEqual(whileRunning);
});

test('Medium: the rows inside an open hub turn keep their keys from the live stream to the stored transcript (bug: the parts and head of an open hub turn change keys when their blocks move from the live stream to the stored transcript (a stop settles it), so every inner row of the open turn remounts)', () => {
  const messageId = '33333333-3333-4333-8333-333333333333';
  const live = liveAfter(
    streamed(
      {
        type: 'messageDelivered',
        id: messageId,
        text: 'CI finished on PR 4',
        from: { kind: 'hub' },
      },
      1_000,
    ),
    streamed({ type: 'thinking', block: 0, text: 'Plan it.' }, 1_500),
    streamed({ type: 'answer', block: 1, text: 'Looking at the run' }, 2_000),
    streamed(
      {
        type: 'toolUse',
        id: 'u1',
        name: 'Bash',
        label: 'Bash step',
        startedAt: '2026-10-30T12:01:10Z',
      },
      3_000,
    ),
    streamed({ type: 'toolResult', id: 'u1', ok: true, output: 'ok', durationMs: 5 }, 4_000),
    streamed({ type: 'answer', block: 2, text: 'All green' }, 5_000),
  );
  const opener = message(0, 'user', 'Start', '2026-10-30T12:00:00Z');
  const whileRunning = openRowKeys([opener], live);
  const afterStop = openRowKeys(
    [
      opener,
      message(1, 'user', 'CI finished on PR 4', '2026-10-30T12:01:00Z', {
        fromHub: true,
        from: { kind: 'hub' },
        id: messageId,
      }),
      thought(2, 'Plan it.'),
      message(3, 'assistant', 'Looking at the run', '2026-10-30T12:01:05Z'),
      call(4, 'u1'),
      outcome(5, 'u1'),
      message(6, 'assistant', 'All green', '2026-10-30T12:01:20Z'),
    ],
    emptyLive,
  );
  expect(whileRunning).toHaveLength(8);
  expect(afterStop).toEqual(whileRunning);
});

test.each([
  { name: 'taken in at a tool boundary', startsTurn: false, kinds: ['owner'] as Array<string> },
  {
    name: 'begun as its own turn after the result',
    startsTurn: true,
    kinds: ['owner', 'hub'] as Array<string>,
  },
])(
  "Medium: a hub message groups the same live and after a reload: $name (bug: a hub message the CLI began as a turn of its own after the run's result (a message pushed in the turn's last moments) folds into the running turn live but is stored as a turn start, so a reload splits it into its own hub turn)",
  ({ startsTurn, kinds }) => {
    const messageId = '44444444-4444-4444-8444-444444444444';
    const live = liveAfter(
      streamed({ type: 'answer', block: 0, text: 'Working on it' }, 1_000),
      streamed(
        {
          type: 'messageDelivered',
          id: messageId,
          text: 'CI finished on PR 4',
          from: { kind: 'hub' },
          ...(startsTurn ? { startsTurn: true } : {}),
        },
        2_000,
      ),
    );
    const segmentKinds = (messages: Array<TranscriptEntry>, from: LiveSession): Array<string> =>
      segmentsOf(
        assembleTranscript({
          messages,
          live: from,
          children: [],
          questions: [],
          active: true,
          senderName,
        }),
      ).map((segment) => segment.kind);
    const stored = [
      message(0, 'user', 'Start', '2026-10-30T12:00:00Z'),
      message(1, 'assistant', 'Working on it', '2026-10-30T12:00:05Z'),
      message(2, 'user', 'CI finished on PR 4', '2026-10-30T12:01:00Z', {
        fromHub: true,
        from: { kind: 'hub' },
        id: messageId,
        midTurn: !startsTurn,
      }),
    ];
    expect(segmentKinds([stored[0] as TranscriptEntry], live)).toEqual(kinds);
    expect(segmentKinds(stored, emptyLive)).toEqual(kinds);
  },
);

test("Medium: a hub turn stopped with the Stop button reads as stopped in its collapsed row (bug: a hub turn stopped with the Stop button reads as done: the stop's turnInterrupted turns the cut answer from stopped to discarded, which the collapsed row did not count as a stop)", () => {
  const live = liveAfter(
    streamed(
      {
        type: 'messageDelivered',
        id: '55555555-5555-4555-8555-555555555555',
        text: 'CI finished on PR 4',
        from: { kind: 'hub' },
      },
      1_000,
    ),
    streamed({ type: 'answer', block: 0, text: 'Looking at the run' }, 2_000),
    streamed(
      {
        type: 'turnEnd',
        resultUuid: 'r',
        isError: false,
        cancelled: true,
        terminalReason: null,
        undelivered: [],
        durationMs: 5_000,
        inputTokens: 10,
        outputTokens: 20,
      },
      3_000,
    ),
    streamed({ type: 'turnInterrupted' }, 3_100),
  );
  const entries = assembleTranscript({
    messages: [],
    live,
    children: [],
    questions: [],
    active: false,
    senderName,
  });
  const [segment] = segmentsOf(entries);
  expect(segment?.kind).toBe('hub');
  expect(segment === undefined ? undefined : summaryOf(segment, false).state).toBe('stopped');
});
