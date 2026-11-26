import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { startTurn } from '../modules/claude/execute';
import { createBlockStream } from '../modules/claude/blockStream';
import type { BlockStream } from '../modules/claude/blockStream';
import { NO_REDACTION } from '../modules/secrets/redact';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The text of a block being written when a connection subscribes (blockSnapshot, SessionEvent.ts),
 * through the real app, database and websocket, with the agent runner replaced by a stub that
 * feeds the real block stream (claude/blockStream.ts) by hand: the stub's turn writes one answer
 * block and closes it, then writes a second in two halves and waits for the test between them.
 */

type RawEvent = Parameters<BlockStream['handle']>[0];
const rawStart = { type: 'content_block_start', index: 0, content_block: { type: 'text' } };
const rawStop = { type: 'content_block_stop', index: 0 };
const rawText = (text: string) => ({
  type: 'content_block_delta',
  index: 0,
  delta: { type: 'text_delta', text },
});
const raw = (event: Record<string, unknown>): RawEvent => event as unknown as RawEvent;

const CLOSED_BLOCK = 'A block that ended before the page opened.';
const FIRST_HALF = 'The start of a long answer, ';
const SECOND_HALF = 'and the rest of it.';

let writeSecondHalf = (): void => undefined;
let h: Harness;

const stubRunner: typeof startTurn = (_prompt, session, _options, { emit, openingId }) => {
  const stream = createBlockStream(
    (event) => emit({ ...event, sessionId: session.id }),
    NO_REDACTION,
  );
  const secondHalfGate = Promise.withResolvers<void>();
  writeSecondHalf = () => secondHalfGate.resolve();
  if (openingId !== undefined) {
    emit({ type: 'messageDelivered', id: openingId, sessionId: session.id });
  }
  const done = (async () => {
    stream.handle(raw(rawStart));
    stream.handle(raw(rawText(CLOSED_BLOCK)));
    stream.handle(raw(rawStop));
    stream.handle(raw(rawStart));
    stream.handle(raw(rawText(FIRST_HALF)));
    await secondHalfGate.promise;
    stream.handle(raw(rawText(SECOND_HALF)));
    stream.handle(raw(rawStop));
    emit({
      type: 'turnEnd',
      resultUuid: crypto.randomUUID(),
      isError: false,
      cancelled: false,
      terminalReason: null,
      undelivered: [],
      durationMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      sessionId: session.id,
    });
    return {
      blocks: stream.blocks,
      resultUuid: crypto.randomUUID(),
      isError: false,
      failure: null,
      cancelled: false,
      terminalReason: null,
      turnUsd: 0,
      totalUsd: 0,
      tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
      durationMs: 0,
      stalled: false,
      contextUsed: 10,
      contextMax: 200_000,
      undelivered: [],
      systemPrompt: [],
      contextNudgeTokens: 0,
      contextNudged: false,
    };
  })();
  return {
    send: () => null,
    cancel: () => secondHalfGate.resolve(),
    blockSnapshots: () =>
      stream
        .snapshot()
        .map((block) => ({ type: 'blockSnapshot' as const, ...block, sessionId: session.id })),
    done,
  };
};

beforeAll(async () => {
  h = await startHarness({
    runner: stubRunner,
    measureTokens: async (texts) => Promise.resolve(texts.map((text) => text.length)),
    measureToolTokens: async (tools) => Promise.resolve(tools.length),
    measureHubToolTokens: async () => Promise.resolve(1),
  });
});

afterAll(async () => {
  writeSecondHalf();
  await h.stop();
});

const setUpUser = async (): Promise<{ user: number; projectId: number; agentId: number }> => {
  const user = await h.newUser();
  await h.newAccount(user);
  const project = await h.api(user, 'POST', '/api/v1/projects', { name: 'Work' });
  const projectId = project.json.id as number;
  const agent = await h.api(user, 'POST', '/api/v1/agents', {
    name: 'Writer',
    definition: 'You are Writer.',
    defaultModel: 'haiku',
    defaultEffort: 'low',
    tools: ['Read'],
    ruleIds: [],
    runbookIds: [],
    roleIds: [],
    excludedRuleIds: [],
    excludedRunbookIds: [],
    projectIds: [projectId],
  });
  return { user, projectId, agentId: agent.json.id as number };
};

// Bug caught: a page that subscribes mid-turn gets only the deltas written after it joined, so an
// open block starts mid-sentence, and a block that closed a moment before (the CLI has not stored
// it yet) shows nowhere until the turn ends. Medium tier (the subscribe-to-socket contract): the
// late subscriber gets the closed block and the open block's text so far, in order, then only the
// next delta, with no overlap, and another user's subscribe to the same session gets none.
test('a subscriber that joins mid-turn gets the closed block and the open one so far, then only the next delta', async () => {
  const owner = await setUpUser();
  const stranger = await setUpUser();
  const writer = h.connect(owner.user);
  const reader = h.connect(owner.user);
  const outsider = h.connect(stranger.user);
  await Promise.all([writer.opened, reader.opened, outsider.opened]);

  writer.send({ type: 'send', agentId: owner.agentId, projectId: owner.projectId, text: 'go' });
  const first = await writer.next((m) => m.type === 'answer' && m.text === FIRST_HALF);
  const sessionId = first.sessionId as string;

  reader.send({ type: 'subscribe', sessionIds: [sessionId] });
  outsider.send({ type: 'subscribe', sessionIds: [sessionId] });
  await reader.next((m) => m.type === 'subscribed');
  await outsider.next((m) => m.type === 'error');
  writeSecondHalf();
  await reader.next((m) => m.type === 'turnEnd');
  await writer.next((m) => m.type === 'turnEnd');

  const seen = (client: typeof reader) =>
    client.received
      .filter((m) => ['blockSnapshot', 'thinking', 'answer'].includes(m.type))
      .map((m) => [m.type, m.block, m.text, m.open]);
  expect(seen(reader)).toEqual([
    ['blockSnapshot', 0, CLOSED_BLOCK, false],
    ['blockSnapshot', 1, FIRST_HALF, true],
    ['answer', 1, SECOND_HALF, undefined],
  ]);
  // a page that was already open sees the deltas alone, as before
  expect(seen(writer)).toEqual([
    ['answer', 0, CLOSED_BLOCK, undefined],
    ['answer', 1, FIRST_HALF, undefined],
    ['answer', 1, SECOND_HALF, undefined],
  ]);
  expect(seen(outsider)).toEqual([]);
  await Promise.all([writer.close(), reader.close(), outsider.close()]);
});
