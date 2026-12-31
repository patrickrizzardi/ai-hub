import { expect, test } from 'bun:test';

import type { TranscriptEntry } from '../api/types';
import type { SessionEventBody } from '@shared/validation/SessionEvent';

import type { SessionEvent } from '../api/types';
import type { LiveAction, LiveItem, LiveSession } from './live';
import { emptyLive, liveReducer } from './live';
import { openTool, toolCalls } from './tools';

const id = 's1';

/** Folds the actions into one session's live state, the way the socket and the page feed it. */
const run = (...actions: Array<LiveAction>): LiveSession =>
  actions.reduce(liveReducer, {})[id] ?? emptyLive;

const event = (body: SessionEventBody, at = 1_000): LiveAction => ({
  type: 'event',
  event: { ...body, sessionId: id } as SessionEvent,
  at,
});
const answer = (text: string, block = 0): LiveAction => event({ type: 'answer', block, text });
let sends = 0;
const sent = (text: string, busy = false): LiveAction => {
  sends += 1;
  return {
    type: 'sent',
    sessionId: id,
    text,
    busy,
    at: 1_000,
    order: sends,
    clientId: `c-${text}`,
  };
};
const ack = (ackId: string, clientId?: string): LiveAction => ({
  type: 'acked',
  sessionId: id,
  id: ackId,
  ...(clientId === undefined ? {} : { clientId }),
});
const delivered = (deliveredId: string): LiveAction =>
  event({ type: 'messageDelivered', id: deliveredId });
const refused = (message: string): LiveAction => ({ type: 'refused', message, at: 1_000 });
const turnEnd = (cancelled = false): LiveAction =>
  event({
    type: 'turnEnd',
    resultUuid: 'r',
    isError: false,
    cancelled,
    terminalReason: null,
    undelivered: [],
    durationMs: 9_000,
    inputTokens: 3_000,
    outputTokens: 200,
  });

const kinds = (items: ReadonlyArray<LiveItem>): Array<string> =>
  items.map((item) =>
    item.kind === 'answer' && item.cut !== null ? `cut:${item.cut}` : item.kind,
  );
const texts = (items: ReadonlyArray<LiveItem>): Array<string> =>
  items.flatMap((item) => ('text' in item ? [item.text] : []));

test('High: answer deltas join within a block and a new block number starts a new item (bug: answer deltas overwrite each other, or two blocks run together into one paragraph)', () => {
  const live = run(answer('Hel'), answer('lo'), answer('Next', 1));
  expect(texts(live.items)).toEqual(['Hello', 'Next']);
  expect(live.open).toBe(true);
});

test("High: every event stamps the session with its arrival time, and a reset forgets it (bug: a working agent's tile counts quiet time from the start of the run, or from a clock the reducer read itself, so it shows an agent that is acting as long silent)", () => {
  expect(
    run(answer('Hel'), event({ type: 'cost', turnUsd: 0.5, totalUsd: 1 }, 2_500)).lastEventAt,
  ).toBe(2_500);
  expect(emptyLive.lastEventAt).toBeNull();
  expect(run(answer('Hel'), { type: 'reset' }).lastEventAt).toBeNull();
});

test('High: a message sent while the agent works queues, and its delivery is matched by the acked id (bug: a message sent mid-turn shows as sent at once (no queued state), or a delivery pairs it with the wrong bubble when the hub hands the queue over out of send order)', () => {
  const queued = run(
    sent('first'),
    ack('m1'),
    sent('second', true),
    sent('third', true),
    ack('m2'),
    ack('m3'),
  );
  expect(texts(queued.items)).toEqual(['first']);
  expect(queued.queued.map((item) => [item.text, item.id])).toEqual([
    ['second', 'm2'],
    ['third', 'm3'],
  ]);

  const thirdFirst = run(
    sent('first'),
    ack('m1'),
    sent('second', true),
    sent('third', true),
    ack('m2'),
    ack('m3'),
    delivered('m3'),
  );
  expect(thirdFirst.queued.map((item) => item.text)).toEqual(['second']);
  expect(texts(thirdFirst.items)).toEqual(['first', 'third']);

  // a hub message (a report) matches no queued id and leaves the queue alone
  expect(
    run(sent('first'), sent('second', true), ack('m1'), ack('m2'), delivered('hub')).queued,
  ).toHaveLength(1);
});

test("High: a refused send does not take the ack of the send after it (bug: a refused send takes the next send's ack, so that message's delivery is matched to the wrong bubble)", () => {
  const live = run(
    sent('go'),
    ack('m1'),
    sent('refused', true),
    refused('no'),
    sent('accepted', true),
    ack('m3'),
    delivered('m3'),
  );
  expect(
    live.items
      .filter((item) => item.kind === 'user' && item.undelivered !== true)
      .map((item) => 'text' in item && item.text),
  ).toEqual(['go', 'accepted']);
  expect(live.queued).toEqual([]);
});

test("High: an ack is stamped on the send whose clientId it carries, whatever order replies arrive in (bug: an ack is stamped on the oldest awaiting send whatever send it answers, so a reply that does not come in send order (a refusal that takes no entry, a reply the page could not read) puts a message's id on another bubble and its delivery lands one bubble early)", () => {
  const live = run(
    sent('go'),
    ack('m1', 'c-go'),
    sent('second', true),
    sent('third', true),
    ack('m3', 'c-third'),
    ack('m2', 'c-second'),
  );
  expect(live.queued.map((item) => [item.text, item.id])).toEqual([
    ['second', 'm2'],
    ['third', 'm3'],
  ]);
  expect(live.awaiting).toEqual([]);
});

test('High: a refused send that opened the turn marks its bubble undelivered and the session idle again (bug: a refused idle send leaves the session "working" for good (no turn ever comes), so every later send queues)', () => {
  const live = run(sent('hello'), refused('That agent is gone'));
  expect(live.open).toBe(false);
  expect(live.items).toMatchObject([
    { kind: 'user', text: 'hello', undelivered: true },
    { kind: 'notice', text: 'That agent is gone' },
  ]);
  expect(run(sent('hello'), refused('no'), sent('again')).queued).toEqual([]);
});

test('High: a refused mid-turn send leaves the queue and shows as not delivered, the turn still running (bug: a refused mid-turn send stays "queued" with a live Force send, which stops a step for a message the server never took)', () => {
  const live = run(sent('go'), ack('m1'), sent('late', true), refused('Too long'));
  expect(live.queued).toEqual([]);
  expect(live.open).toBe(true);
  expect(live.items).toMatchObject([
    { kind: 'user', text: 'go' },
    { kind: 'user', text: 'late', undelivered: true },
    { kind: 'notice', text: 'Too long' },
  ]);
});

test('High: a send that starts a turn is never queued, and an ack for an untracked session is ignored (bug: a message that starts a turn sits as "queued" for good, since no messageDelivered ever comes for it; or an ack for a session the page does not track creates empty state)', () => {
  const live = run(sent('hello'), ack('opening'));
  expect(live.queued).toEqual([]);
  expect(live.items).toMatchObject([{ kind: 'user', text: 'hello', id: 'opening' }]);

  const stranger: LiveAction = { type: 'acked', sessionId: 'elsewhere', id: 'x' };
  expect(liveReducer({}, stranger)).toEqual({});
});

test('High: an interrupt marks the stopped turn’s streamed text discarded and settle keeps it (bug: text the agent never saw (streamed before an interrupt) reads as part of the conversation, or vanishes from the screen when the transcript reloads)', () => {
  const live = run(answer('half a thou'), turnEnd(true), event({ type: 'turnInterrupted' }), {
    type: 'settle',
    sessionId: id,
    through: 1,
    total: 7,
    generation: 0,
  });
  const [kept] = live.items.filter((item) => item.kind === 'answer');
  expect(kept).toMatchObject({ cut: 'discarded', text: 'half a thou', anchor: 7 });
  expect(live.turn).toBe(1);
});

test('High: an error ends the turn, drops queued messages with a notice, and the notice survives settle (bug: a failed turn leaves messages waiting forever, or its error is dropped when the transcript reloads)', () => {
  const live = run(
    sent('go'),
    sent('wait for me', true),
    event({ type: 'error', message: 'The agent crashed' }),
    { type: 'settle', sessionId: id, through: 1, total: 2, generation: 0 },
  );
  expect(live.open).toBe(false);
  expect(live.queued).toEqual([]);
  expect(texts(live.items)).toEqual([
    'go',
    'The agent crashed',
    '1 message you sent was not delivered: the turn failed',
  ]);
});

test("High: a message sent into a turn that errors stays after settle, marked undelivered and anchored (bug: a turn that ends in an error stores nothing, and settle drops the user's sent message, so it vanishes with no sign it was never delivered)", () => {
  const live = run(sent('go'), event({ type: 'error', message: 'boom' }), {
    type: 'settle',
    sessionId: id,
    through: 1,
    total: 4,
    generation: 0,
  });
  const [user] = live.items.filter((item) => item.kind === 'user');
  expect(user).toMatchObject({ text: 'go', undelivered: true, anchor: 4 });
});

test("High: a settle that started before a reset is ignored, one started after it applies (bug: a settle still in flight when the socket reconnects lands against the restarted turn counter and wipes the new turn's streamed items)", () => {
  const before = run(sent('one'), answer('first'), turnEnd()).generation;
  expect(before).toBe(0);
  const afterReset = [sent('one'), answer('first'), turnEnd(), { type: 'reset' } as LiveAction];
  const stale = run(...afterReset, sent('two'), answer('second'), {
    type: 'settle',
    sessionId: id,
    through: 1,
    total: 2,
    generation: before,
  });
  expect(texts(stale.items)).toEqual(['two', 'second']);
  const fresh = run(...afterReset, sent('two'), answer('second'), {
    type: 'settle',
    sessionId: id,
    through: 1,
    total: 2,
    generation: stale.generation,
  });
  expect(texts(fresh.items)).toEqual([]);
});

test('Medium: a nudge shows as a notice that settle drops, a stop notice settle keeps (bug: the nudge never reaches the screen, or a nudge the transcript already holds as a hub message shows twice after reload)', () => {
  const live = run(
    event({ type: 'nudge', kind: 'context', text: 'Your context is large.' }),
    event({
      type: 'turnNotice',
      kind: 'classifierStop',
      requestedModel: null,
      actualModel: null,
      message: 'A safety check stopped a request.',
    }),
    turnEnd(),
  );
  expect(texts(live.items)).toEqual([
    'Context nudge: Your context is large.',
    'A safety check stopped a request.',
  ]);
  const settled = liveReducer(
    { [id]: live },
    { type: 'settle', sessionId: id, through: 1, total: 3, generation: 0 },
  )[id];
  expect(texts(settled?.items ?? [])).toEqual(['A safety check stopped a request.']);
});

test("High: settle drops only the turns the transcript holds (bug: settling after turn 1's reload also wipes turn 2, already streaming, off the screen)", () => {
  const live = run(sent('one'), answer('first answer'), turnEnd(), answer('second answer'), {
    type: 'settle',
    sessionId: id,
    through: 1,
    total: 2,
    generation: 0,
  });
  // turn 1's figures stay for the footer of its answer, which the transcript will hold
  expect(kinds(live.items)).toEqual(['stats', 'answer']);
  expect(texts(live.items)).toEqual(['second answer']);
});

test('Medium: force send keeps one bubble, and a user cancel drops the waiting messages with a notice (bug: Force send leaves a second bubble for the same message, or Stop turn leaves waiting messages that will never arrive)', () => {
  const queued = run(sent('go'), sent('now', true));
  const key = queued.queued[0]?.key ?? '';
  const interrupting = liveReducer(
    { [id]: queued },
    { type: 'forceSend', sessionId: id, key, clientId: 'force-1' },
  )[id];
  expect(interrupting?.queued).toMatchObject([{ text: 'now', interrupting: true }]);

  const cancelled = liveReducer({ [id]: queued }, { type: 'cancelled', sessionId: id, at: 2_000 })[
    id
  ];
  expect(cancelled?.queued).toEqual([]);
  expect(texts(cancelled?.items ?? [])).toContain(
    '1 message you sent was not delivered: the turn was stopped first',
  );
});

const toolUse = (toolId: string): LiveAction =>
  event({
    type: 'toolUse',
    id: toolId,
    name: 'Bash',
    label: 'bun test',
    startedAt: '2026-10-30T12:00:00Z',
  });
const toolResult = (
  toolId: string,
  over: { ok?: boolean; childSessionId?: string } = {},
): LiveAction =>
  event({
    type: 'toolResult',
    id: toolId,
    ok: over.ok ?? true,
    output: 'done',
    durationMs: 900,
    ...over,
  });

test('High: a tool result is folded into its call by id, in any order of arrival (bug: a result lands on the wrong call (or on none) so a finished call shows as running, or a result for an unknown call invents a row)', () => {
  const live = run(toolUse('a'), toolUse('b'), toolResult('b', { ok: false }), toolResult('zzz'));
  const calls = live.items.flatMap((item) => (item.kind === 'tool' ? [item.call] : []));
  expect(calls.map((call) => [call.id, call.result?.ok ?? null])).toEqual([
    ['a', null],
    ['b', false],
  ]);
  expect(live.open).toBe(true);
});

test('High: a second announcement of a call names its row instead of adding one (bug: a call announced as the model begins writing it and again once it is whole shows as two rows, or keeps the name-only step it was first announced with)', () => {
  const live = run(
    event({
      type: 'toolUse',
      id: 'd',
      name: 'mcp__hub__dispatch_agent',
      label: 'dispatch_agent',
      startedAt: '2026-10-30T12:00:00Z',
    }),
    event({
      type: 'toolUse',
      id: 'd',
      name: 'mcp__hub__dispatch_agent',
      label: 'dispatch_agent agent 3',
      startedAt: '2026-10-30T12:00:20Z',
    }),
  );
  const calls = live.items.flatMap((item) => (item.kind === 'tool' ? [item.call] : []));
  expect(calls.map((call) => [call.id, call.label, call.startedAt])).toEqual([
    ['d', 'dispatch_agent agent 3', Date.parse('2026-10-30T12:00:00Z')],
  ]);
});

const typing = (toolId: string, text: string): LiveAction =>
  event({ type: 'toolTyping', id: toolId, text });
const typingOf = (live: LiveSession, toolId: string): string | undefined =>
  live.items.flatMap((item) =>
    item.kind === 'tool' && item.call.id === toolId ? [item.call.typing] : [],
  )[0];

test('Medium: a call shows what the model is typing until the whole call or its result arrives (bug: what the model is typing stays on a call after the call is whole or answered (a stopped call has only a result), or an event for a call this page never saw invents a row)', () => {
  const typed = run(toolUse('a'), typing('a', 'first'), typing('a', 'first, then more'));
  expect(typingOf(typed, 'a')).toBe('first, then more');
  expect(typingOf(run(toolUse('a'), typing('a', 'x'), toolUse('a')), 'a')).toBeUndefined();
  expect(typingOf(run(toolUse('a'), typing('a', 'x'), toolResult('a')), 'a')).toBeUndefined();
  expect(run(typing('ghost', 'x')).items).toEqual([]);
});

test("High: a delivered message the page did not send shows with its sender, and one it sent is not doubled (bug: a message another agent sent (a dispatch brief, a report) never shows until the turn ends and the transcript is read again, or a turn's first message the page sent itself shows twice when its delivery carries its words)", () => {
  const brief = event({
    type: 'messageDelivered',
    id: 'm1',
    text: 'Patch the gate.',
    from: { kind: 'session', sessionId: 'boss' },
  });
  const theirs = run(brief);
  expect(theirs.items.map((item) => (item.kind === 'user' ? [item.text, item.from] : []))).toEqual([
    ['Patch the gate.', { kind: 'session', sessionId: 'boss' }],
  ]);
  const mine = run(
    sent('Fix it.'),
    ack('m2'),
    event({ type: 'messageDelivered', id: 'm2', text: 'Fix it.', from: { kind: 'user' } }),
  );
  expect(texts(mine.items)).toEqual(['Fix it.']);
});

test("High: a finished turn keeps its time and tokens through settle, and a stopped one has none (bug: the final answer's time and tokens vanish when the turn settles, or a stopped turn claims figures)", () => {
  const done = run(answer('Hi'), turnEnd());
  const settled = liveReducer(
    { [id]: done },
    {
      type: 'settle',
      sessionId: id,
      through: 1,
      total: 4,
      generation: 0,
    },
  )[id];
  expect(settled?.items).toMatchObject([
    { kind: 'stats', durationMs: 9_000, tokens: 3_200, anchor: 4 },
  ]);
  expect(run(answer('Hi'), turnEnd(true)).items.some((item) => item.kind === 'stats')).toBe(false);
});

test('High: a call left unanswered by a stopped turn is never answered, and only a new call is open (bug: after a stop mid-call, the killed call (no result ever) keeps spinning and offers Force send once the next turn starts)', () => {
  const stopped = run(toolUse('t1'), turnEnd(true), answer('Continuing'));
  const calls = toolCalls([], stopped);
  expect(calls).toMatchObject([{ id: 't1', over: true, result: null }]);
  expect(openTool(calls, true)).toBeNull();

  const next = run(toolUse('t1'), turnEnd(true), toolUse('t2'));
  expect(openTool(toolCalls([], next), true)?.id).toBe('t2');
});

test("High: a live result resolves a call that came only from the transcript (bug: a result for a call the live copy never held (opened mid-turn, or dropped by a reconnect) is discarded, so the transcript's result-less call spins for good)", () => {
  const entries: Array<TranscriptEntry> = [
    {
      type: 'toolUse',
      index: 0,
      id: 't1',
      name: 'Bash',
      label: 'bun test',
      startedAt: '2026-10-30T12:00:00Z',
    },
  ];
  const live = run(toolResult('t1', { ok: false }));
  expect(toolCalls(entries, live)).toMatchObject([
    { id: 't1', result: { ok: false }, over: false },
  ]);
  expect(openTool(toolCalls(entries, live), true)).toBeNull();
  // the same result held after a reset-free settle of a later turn is pruned once the transcript has it
  const settled = liveReducer(
    { [id]: live },
    { type: 'settle', sessionId: id, through: 1, total: 2, generation: 0 },
  )[id];
  expect(settled?.results).toEqual({});
});
