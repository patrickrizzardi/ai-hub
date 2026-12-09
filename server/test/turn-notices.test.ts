import { afterAll, beforeAll, describe, expect, jest, mock, spyOn, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as sdk from '@anthropic-ai/claude-agent-sdk';
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { RunOptions, startTurn, Turn } from '../modules/claude/execute';
import type { StartTurn } from '../modules/sessions/turns';
import type { SessionEvent } from '../../shared/validation/SessionEvent';
import type { ServiceInstanceView } from '../../shared/validation/Services';
import { setEnv } from './envVars';
import { fakeClock } from './fakeClock';
import { createFakeServers } from './fakeServiceServers';
import { startFakeDaemon } from './fakeDaemon';
import type { FakeDaemon } from './fakeDaemon';
import { startScratchDatabase, TEST_CLAUDE_TOKEN } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * What startTurn tells the session when the CLI stops a request with its safety classifier or a
 * turn runs on another model than it asked for (modules/claude/turnNotice.ts). The real turn loop
 * runs, with the real session and usage rows in a scratch database; only the SDK's `startup` is
 * replaced, by a fake CLI that streams a fixture. The fixtures follow the SDK's own message types,
 * and the first run's observation (sonnet 5.5 falling back to sonnet 5 after a stop, with isError
 * false and terminalReason completed). Unverified live: no classifier stop could be provoked, so
 * the stop fixture is what the types say the CLI sends, not a capture.
 *
 * The same fake checks which messages a turn reports delivered, which only the turn loop can tell
 * (its command_lifecycle frames are read nowhere else): a fake that reads the turn's prompt channel
 * learns the ids the hub stamped and streams lifecycle frames for them.
 *
 * And it streams the raw API events of several model steps, to check the row recorded for each
 * request and the run's one cache-miss notice (modules/claude/requestLog.ts; the detector's own
 * cases are in cache-miss.test.ts).
 *
 * And it streams tool calls and their results, in the shapes a live CLI run sent and stored them,
 * to check the toolUse and toolResult events against what the transcript route returns for the
 * same entries once they are stored (modules/claude/toolEvents.ts, sessions/transcript.ts).
 *
 * And a turn of a project that attaches a service (claude/turnAccess.ts turnServices), with the
 * services daemon faked at its Engine API (fakeDaemon.ts) and the catalog's servers at their wire
 * (fakeServiceServers.ts): what the turn scrubs of the service's password, and when its lease ends.
 * What the agent reaches through the sandbox is agent-env.test.ts's.
 */

let db: ScratchDatabase;
let run: typeof startTurn;
let accountId: number;
let userId: number;

// What the fake CLI streams for the next turn.
let streamed: Array<Record<string, unknown>> = [];

type Script = (
  prompt: AsyncIterator<SDKUserMessage>,
) => AsyncGenerator<Record<string, unknown>, void>;
// When set, the fake CLI runs this instead, reading the turn's prompt channel as the CLI does.
let scripted: Script | null = null;
// What the fake CLI saw, in order: a script's own marks and every interrupt() it was sent.
const seen: Array<string> = [];

// When set, called with the options the turn started the CLI with, as the CLI would use them.
let onStartup: ((options: Record<string, unknown>) => Promise<void>) | null = null;

const fakeStartup = async (args: { options: Record<string, unknown> }): Promise<unknown> => {
  await onStartup?.(args.options);
  return {
    close: () => undefined,
    query: (prompt: AsyncIterable<SDKUserMessage>) =>
      Object.assign(
        scripted === null
          ? (async function* () {
              for (const message of streamed) yield message;
            })()
          : scripted(prompt[Symbol.asyncIterator]()),
        {
          close: () => undefined,
          interrupt: async () => {
            seen.push('interrupt');
            return Promise.resolve();
          },
        },
      ),
  };
};

beforeAll(async () => {
  db = await startScratchDatabase();
  const { default: User } = await import('../database/models/User');
  const { createAccount } = await import('../modules/secrets/accounts');
  const user = await User.create({ email: 'n@test.local', password: 'unused', name: 'N' });
  userId = user.id;
  accountId = (await createAccount(userId, { name: 'Claude', token: TEST_CLAUDE_TOKEN })).id;
  await mock.module('@anthropic-ai/claude-agent-sdk', () => ({ ...sdk, startup: fakeStartup }));
  ({ startTurn: run } = await import('../modules/claude/execute'));
});

afterAll(async () => {
  await db.stop();
});

const options: RunOptions = {
  model: 'sonnet',
  effort: 'low',
  cwd: '/workspaces/unused',
  title: 'notices',
  tools: [],
  systemPrompt: '',
  context: [],
};

const SONNET_5_5 = 'claude-sonnet-5-5';
const SONNET_5 = 'claude-sonnet-5';

const used = (): Record<string, unknown> => ({
  inputTokens: 10,
  outputTokens: 5,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
  webSearchRequests: 0,
  costUSD: 0.001,
  contextWindow: 1_000_000,
  maxOutputTokens: 64_000,
});

const init = (model: string): Record<string, unknown> => ({
  type: 'system',
  subtype: 'init',
  model,
});

// The result of a finished turn, completed and not an error, as in the observed run.
const result = (extra: Record<string, unknown>): Record<string, unknown> => ({
  type: 'result',
  subtype: 'success',
  is_error: false,
  terminal_reason: 'completed',
  stop_reason: 'end_turn',
  result: 'a private answer',
  duration_ms: 1,
  duration_api_ms: 1,
  num_turns: 1,
  total_cost_usd: 0.001,
  usage: {},
  permission_denials: [],
  uuid: crypto.randomUUID(),
  session_id: 'unused',
  ...extra,
});

// Runs one turn against the fake CLI and returns the events it emitted, in order.
const turnEvents = async (
  messages: Array<Record<string, unknown>>,
): Promise<Array<SessionEvent>> => {
  streamed = messages;
  const events: Array<SessionEvent> = [];
  const turn = run('hello', { userId, id: crypto.randomUUID() }, options, {
    emit: (event) => events.push(event),
  });
  await turn.done;
  return events;
};

const notices = (events: Array<SessionEvent>): Array<SessionEvent> =>
  events.filter((event) => event.type === 'turnNotice');

// One model step as the stream shows it: its start with the input and cache counts, its end with
// the final output count.
const step = (
  model: string | undefined,
  cacheRead: number,
  cacheWrite: number,
  output: number,
): Array<Record<string, unknown>> => {
  const streamEvent = (event: Record<string, unknown>): Record<string, unknown> => ({
    type: 'stream_event',
    parent_tool_use_id: null,
    uuid: crypto.randomUUID(),
    session_id: 'unused',
    event,
  });
  return [
    streamEvent({
      type: 'message_start',
      message: {
        model,
        usage: {
          input_tokens: 3,
          output_tokens: 1,
          cache_read_input_tokens: cacheRead,
          cache_creation_input_tokens: cacheWrite,
          cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: cacheWrite },
        },
      },
    }),
    streamEvent({
      type: 'message_delta',
      delta: { stop_reason: 'tool_use' },
      usage: { output_tokens: output },
    }),
  ];
};

describe('a turn notice', () => {
  // Medium tier (a turn's events). Bug caught: a request the safety classifier stopped ending as
  // an ordinary completed turn that tells the session nothing, while the CLI carried on with a
  // fallback model and rewrote the cache.
  test('tells the session a safety stop happened and which model it fell back to', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const events = await turnEvents([
        init(SONNET_5_5),
        {
          type: 'system',
          subtype: 'model_refusal_fallback',
          trigger: 'refusal',
          direction: 'retry',
          original_model: SONNET_5_5,
          fallback_model: SONNET_5,
          content: 'a private message about the stop',
        },
        result({
          safety_stops: 1,
          modelUsage: { [SONNET_5_5]: used(), [SONNET_5]: used() },
        }),
      ]);
      expect(notices(events)).toEqual([
        {
          type: 'turnNotice',
          kind: 'classifierStop',
          requestedModel: SONNET_5_5,
          actualModel: SONNET_5,
          message: 'A safety check stopped this request, so the answer may be incomplete.',
          sessionId: expect.any(String),
        },
      ]);
      // after the cost and before turnEnd, so a UI can attach it to the turn that just finished
      expect(events.map((event) => event.type).slice(-3)).toEqual([
        'cost',
        'turnNotice',
        'turnEnd',
      ]);
      const logged = warn.mock.calls.flat().join(' ');
      expect(logged).toContain('classifierStop');
      expect(logged).toContain(SONNET_5);
      expect(logged).not.toContain('private');
    } finally {
      warn.mockRestore();
    }
  });

  // Medium tier. Bug caught: a turn that quietly ran on another model than the agent asked for,
  // with the usage and cache numbers shifting and nothing saying why.
  test('tells the session when the usage names a model other than the one asked for', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const events = await turnEvents([
        init(SONNET_5_5),
        result({ modelUsage: { [SONNET_5]: used() } }),
      ]);
      expect(notices(events)).toMatchObject([
        {
          kind: 'modelChanged',
          requestedModel: SONNET_5_5,
          actualModel: SONNET_5,
          message: 'This turn ran on a different model than the agent asked for.',
        },
      ]);
      expect(warn.mock.calls.flat().join(' ')).toContain('modelChanged');
    } finally {
      warn.mockRestore();
    }
  });

  // Medium tier. Bug caught: a notice repeated on every turn of a resumed session, because the
  // result's modelUsage is cumulative and keeps naming a model an earlier turn used, or sent for a
  // turn that ran on exactly the model it asked for.
  test('says nothing when this turn ran on the model it asked for', async () => {
    const events = await turnEvents([
      init(SONNET_5_5),
      result({
        modelUsage: { [SONNET_5]: used(), [SONNET_5_5]: used() },
        model_usage_since_last_result: { [SONNET_5_5]: used() },
        safety_stops: 0,
      }),
    ]);
    expect(notices(events)).toEqual([]);
    expect(events.at(-1)?.type).toBe('turnEnd');
  });
});

describe("a run's plan usage windows", () => {
  // Medium tier (the turn loop's hand-off to planLimits.ts). Bug caught: the rate_limit_event a
  // subscription run streams on each request never reaching the account, so the top bar's meters
  // stay empty however much the agents work. The fixture is the event a live haiku run sent.
  test('the rate_limit_event a turn streams is stored on its account', async () => {
    const { planLimitsSettled } = await import('../modules/claude/planLimits');
    const { default: Account } = await import('../database/models/Account');
    await turnEvents([
      init(SONNET_5_5),
      {
        type: 'rate_limit_event',
        rate_limit_info: {
          status: 'allowed',
          resetsAt: 1_793_534_400,
          rateLimitType: 'five_hour',
          overageStatus: 'rejected',
          isUsingOverage: false,
          unifiedWindows: {
            five_hour: { utilization: 0, resetsAt: 1_793_534_400, status: 'allowed' },
            seven_day: { utilization: 0.34, resetsAt: 1_793_869_200, status: 'allowed' },
          },
        },
        uuid: crypto.randomUUID(),
        session_id: 'unused',
      },
      result({
        modelUsage: { [SONNET_5_5]: used() },
        model_usage_since_last_result: { [SONNET_5_5]: used() },
        safety_stops: 0,
      }),
    ]);
    await planLimitsSettled();
    const account = await Account.findByPk(accountId);
    expect(account?.planLimits).toMatchObject({
      fiveHour: { percent: 0, resetsAt: '2026-11-01T12:00:00.000Z' },
      sevenDay: { percent: 34, resetsAt: '2026-11-05T09:00:00.000Z' },
    });
  });
});

describe("a run's API requests", () => {
  // Medium tier (a run's records and events). Bug caught: a model step not recorded or recorded
  // twice, its counts or CLI version not the stream's, a run's requests not compared with the
  // session's earlier run, or a cache-miss notice per missed request instead of one per run, or
  // one sent out of order or for a run that read everything.
  test('records each model step and sends one cache-miss notice for the run', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
    const { default: SessionRequest } = await import('../database/models/SessionRequest');
    const id = crypto.randomUUID();
    const runOn = async (
      messages: Array<Record<string, unknown>>,
      resume: boolean,
    ): Promise<Array<SessionEvent>> => {
      streamed = messages;
      const events: Array<SessionEvent> = [];
      await run('hello', { userId, id, resume }, options, {
        emit: (event) => events.push(event),
      }).done;
      return events;
    };
    const initWith = { ...init(SONNET_5_5), claude_code_version: '2.1.312' };
    const done = result({ modelUsage: { [SONNET_5_5]: used() } });
    try {
      // the first run writes the conversation into the cache, then reads it back
      const first = await runOn(
        [initWith, ...step(SONNET_5_5, 0, 4156, 40), ...step(SONNET_5_5, 4156, 300, 20), done],
        false,
      );
      expect(notices(first)).toEqual([]);
      // the resume misses what the reorder bug made it miss, twice
      const second = await runOn(
        [
          initWith,
          ...step(SONNET_5_5, 3616, 900, 30),
          ...step(SONNET_5_5, 3000, 2000, 10),
          ...step(SONNET_5_5, 5000, 50, 5),
          { ...done, uuid: crypto.randomUUID() },
        ],
        true,
      );
      expect(notices(second)).toEqual([
        {
          type: 'turnNotice',
          kind: 'cacheMiss',
          requestedModel: null,
          actualModel: SONNET_5_5,
          message: expect.stringContaining(
            `missed 840 tokens in session ${id}: request 1 of this run read 3,616 of the 4,456`,
          ),
          sessionId: id,
        },
      ]);
      expect(second.map((event) => event.type).slice(-3)).toEqual([
        'cost',
        'turnNotice',
        'turnEnd',
      ]);
      expect(warn.mock.calls.flat().join(' ')).toContain('cacheMiss');

      const rows = await SessionRequest.findAll({
        where: { sessionId: id },
        order: [['id', 'ASC']],
      });
      expect(
        rows.map((row) => [
          row.requestIndex,
          row.model,
          row.cliVersion,
          row.outputTokens,
          row.cacheReadTokens,
          row.cacheCreationTokens,
          row.cacheCreation1hTokens,
          row.missTokens,
          row.missExpected,
          row.missAlarm,
        ]),
      ).toEqual([
        [0, SONNET_5_5, '2.1.312', 40, 0, 4156, 4156, null, 'firstRequest', false],
        [1, SONNET_5_5, '2.1.312', 20, 4156, 300, 300, 0, null, false],
        [0, SONNET_5_5, '2.1.312', 30, 3616, 900, 900, 840, null, true],
        [1, SONNET_5_5, '2.1.312', 10, 3000, 2000, 2000, 1516, null, true],
        [2, SONNET_5_5, '2.1.312', 5, 5000, 50, 50, 0, null, false],
      ]);
      expect(new Set(rows.map((row) => row.runId)).size).toBe(2);
    } finally {
      warn.mockRestore();
    }
  });

  // Medium tier. Bug caught (card #260): a message_start with no model reached
  // SessionRequest.findOne({ where: { sessionId, model: undefined } }), which Sequelize rejects
  // ("WHERE parameter model has invalid undefined value"), surfacing as a background error; it
  // is now rejected at entry with a named error, and the request after it is still recorded.
  test('rejects a request that starts with no model by name and records the next one', async () => {
    const error = spyOn(console, 'error').mockImplementation(() => undefined);
    const { default: SessionRequest } = await import('../database/models/SessionRequest');
    const id = crypto.randomUUID();
    try {
      streamed = [
        init(SONNET_5_5),
        ...step(undefined, 0, 100, 10),
        ...step(SONNET_5_5, 100, 10, 5),
        result({ modelUsage: { [SONNET_5_5]: used() } }),
      ];
      await run('hello', { userId, id }, options, { emit: () => undefined }).done;
      const logged = error.mock.calls.map((call) => call.map(String).join(' '));
      expect(logged.some((line) => line.includes('RequestWithoutModelError'))).toBe(true);
      expect(logged.join(' ')).not.toContain('invalid undefined value');
      const rows = await SessionRequest.findAll({ where: { sessionId: id } });
      expect(rows.map((row) => [row.requestIndex, row.model])).toEqual([[0, SONNET_5_5]]);
    } finally {
      error.mockRestore();
    }
  });
});

describe('the messages a turn reports delivered', () => {
  const lifecycle = (uuid: string, state: string): Record<string, unknown> => ({
    type: 'command_lifecycle',
    command_uuid: uuid,
    state,
  });

  // Medium tier (a turn's events). Bug caught: a message the stopped turn never delivered reported
  // delivered because the CLI started it after the interrupted result (the next query would then
  // never be given it); the messages an interrupt carries into the next turn never reported
  // delivered, or reported twice; or the first message's blocks sent as one string or reordered,
  // which merges the hub's note into the user's words. And the first message itself never reported,
  // so a message another agent sent that starts a turn never shows until the turn ends (seen live).
  test('reports carried messages once when the first message starts, and nothing after a stop', async () => {
    const opening: Array<SDKUserMessage> = [];
    let queuedId = '';
    let turn: Turn | null = null;
    scripted = async function* (prompt) {
      const first = await prompt.next();
      if (first.done === true) return;
      opening.push(first.value);
      yield init(SONNET_5_5);
      yield lifecycle(first.value.uuid ?? '', 'started');
      yield lifecycle(first.value.uuid ?? '', 'completed');
      queuedId = turn?.send('sent while the turn ran') ?? '';
      yield lifecycle(queuedId, 'queued');
      yield result({ terminal_reason: 'aborted_tools', modelUsage: { [SONNET_5_5]: used() } });
      // the CLI goes on to the queued message after the stop; the hub has stopped reading
      yield lifecycle(queuedId, 'started');
    };
    try {
      const events: Array<SessionEvent> = [];
      turn = run(
        ['the note', 'carried a', 'carried b', 'the new message'],
        { userId, id: crypto.randomUUID() },
        options,
        {
          emit: (event) => events.push(event),
          carried: ['id-a', 'id-b'],
        },
      );
      const ended = await turn.done;
      expect(opening[0]?.message.content).toEqual(
        ['the note', 'carried a', 'carried b', 'the new message'].map((text) => ({
          type: 'text',
          text,
        })),
      );
      expect(events.filter((event) => event.type === 'messageDelivered')).toEqual([
        { type: 'messageDelivered', id: 'id-a', sessionId: expect.any(String) },
        { type: 'messageDelivered', id: 'id-b', sessionId: expect.any(String) },
        { type: 'messageDelivered', id: opening[0]?.uuid ?? '', sessionId: expect.any(String) },
      ]);
      expect(ended.cancelled).toBe(true);
      expect(ended.undelivered).toEqual([{ id: queuedId, text: 'sent while the turn ran' }]);
      expect(events.at(-1)).toMatchObject({
        type: 'turnEnd',
        cancelled: true,
        undelivered: [queuedId],
      });
    } finally {
      scripted = null;
    }
  });

  // High tier (delivery idempotency: a message must reach the model exactly once). Bug caught: a
  // message pushed while the turn was ending, which the CLI then ran as its own turn after the
  // result, was also listed undelivered and sent again, so the model answered it twice and each
  // hub notice (a change approved, a card moved) woke the agent again in a loop (seen live: one
  // approval notice delivered up to six times, a paid turn each). A message the CLI never started
  // is still the hub's to carry.
  test.each([
    { name: 'started after the result', started: [0], carried: [1] },
    { name: 'several, all started after the result', started: [0, 1], carried: [] },
    { name: 'never started, the CLI ends with its input', started: [], carried: [0, 1] },
  ])('a message pushed as the turn ends is delivered once: $name', async ({ started, carried }) => {
    const late = ['first late notice', 'second late notice'];
    const ids: Array<string> = [];
    let openingId = '';
    let turn: Turn | null = null;
    scripted = async function* (prompt) {
      const first = await prompt.next();
      if (first.done === true) return;
      openingId = first.value.uuid ?? '';
      yield init(SONNET_5_5);
      yield lifecycle(openingId, 'started');
      for (const text of late) ids.push(turn?.send(text) ?? '');
      for (const id of ids) yield lifecycle(id, 'queued');
      yield result({ modelUsage: { [SONNET_5_5]: used() } });
      // the hub ends the CLI's input after the result; the CLI runs what it already holds first
      for (const index of started) {
        yield lifecycle(ids[index] ?? '', 'started');
        yield lifecycle(ids[index] ?? '', 'completed');
        yield result({ modelUsage: { [SONNET_5_5]: used() } });
      }
      while ((await prompt.next()).done !== true) {
        // drains the channel to its end
      }
    };
    try {
      const events: Array<SessionEvent> = [];
      turn = run('hello', { userId, id: crypto.randomUUID() }, options, {
        emit: (event) => events.push(event),
      });
      const ended = await turn.done;
      expect(ended.undelivered).toEqual(
        carried.map((index) => ({ id: ids[index] ?? '', text: late[index] ?? '' })),
      );
      expect(
        events.flatMap((event) => (event.type === 'messageDelivered' ? [event.id] : [])),
      ).toEqual([openingId, ...started.map((index) => ids[index] ?? '')]);
      expect(events.at(-1)).toMatchObject({
        type: 'turnEnd',
        undelivered: carried.map((index) => ids[index]),
      });
    } finally {
      scripted = null;
    }
  });

  // High tier (the drain after a result is a live turn). Bug caught: Stop dead while the CLI runs a
  // late message after the turn's result (the hub treated the turn as over, so cancel did nothing
  // and the interrupt waited for the model to finish on its own), and a message sent meanwhile
  // reported nowhere, or pushed to a CLI whose input has ended, or handed to a second CLI on the
  // same session.
  describe('while the CLI runs a message pushed as the turn ended', () => {
    let released = false;
    const release = (): void => {
      released = true;
    };
    let draining: () => void = () => undefined;
    const pushed: Array<string> = [];

    const startDraining = (events: Array<SessionEvent>): { turn: Turn; began: Promise<void> } => {
      seen.length = 0;
      pushed.length = 0;
      let lateId = '';
      let turn: Turn | null = null;
      const began = new Promise<void>((resolve) => {
        draining = resolve;
      });
      released = false;
      scripted = async function* (prompt) {
        const first = await prompt.next();
        if (first.done === true) return;
        yield init(SONNET_5_5);
        yield lifecycle(first.value.uuid ?? '', 'started');
        lateId = turn?.send('late notice') ?? '';
        yield lifecycle(lateId, 'queued');
        yield result({ modelUsage: { [SONNET_5_5]: used() } });
        yield lifecycle(lateId, 'started');
        draining();
        // the late message's turn runs until it finishes or is interrupted
        while (!released && !seen.includes('interrupt')) await Bun.sleep(5);
        yield result({ terminal_reason: 'aborted_tools', modelUsage: { [SONNET_5_5]: used() } });
        for (let next = await prompt.next(); next.done !== true; next = await prompt.next()) {
          pushed.push(JSON.stringify(next.value.message.content));
        }
      };
      turn = run('hello', { userId, id: crypto.randomUUID() }, options, {
        emit: (event) => events.push(event),
      });
      return { turn, began };
    };

    // Bug caught (also): the drain's cancelled result ignored, so the turn ended as a normal finish
    // and what was pending was sent again after the user pressed Stop.
    test('Stop interrupts the drained turn, which ends cancelled so nothing is sent again', async () => {
      const events: Array<SessionEvent> = [];
      try {
        const { turn, began } = startDraining(events);
        await began;
        const id = turn.send('sent before Stop');
        turn.cancel();
        const ended = await turn.done;
        expect(seen).toContain('interrupt');
        // cancelled is what keeps turns.ts from re-delivering the pending message
        expect([ended.cancelled, ended.terminalReason, ended.stalled]).toEqual([
          true,
          'aborted_tools',
          false,
        ]);
        expect(ended.undelivered).toEqual([{ id: id ?? '', text: 'sent before Stop' }]);
        expect(events.at(-1)).toMatchObject({ type: 'turnEnd', cancelled: true });
      } finally {
        release();
        scripted = null;
      }
    });

    // Bug caught: a stall in the drain ended as a normal finish with no notice, and what was pending
    // was sent again instead of dropped.
    test('a stall in the drained turn ends it stalled, with the notice', async () => {
      const { updateHubSettings } = await import('../modules/settings/hubSettings');
      await updateHubSettings({ stallSeconds: 600 });
      const events: Array<SessionEvent> = [];
      try {
        jest.useFakeTimers();
        const { turn, began } = startDraining(events);
        await began;
        jest.advanceTimersByTime(600_000);
        const ended = await turn.done;
        expect(seen).toContain('interrupt');
        expect([ended.cancelled, ended.stalled]).toEqual([true, true]);
        expect(events.filter((event) => event.type === 'turnNotice')).toMatchObject([
          { kind: 'stalled' },
        ]);
      } finally {
        jest.useRealTimers();
        release();
        scripted = null;
        await updateHubSettings({ stallSeconds: null });
      }
    });

    test('a message sent meanwhile is kept for the next turn and never reaches the closed input', async () => {
      try {
        const { turn, began } = startDraining([]);
        await began;
        const id = turn.send('sent during the drain');
        expect(id).not.toBeNull();
        release();
        const ended = await turn.done;
        expect(ended.undelivered).toEqual([{ id: id ?? '', text: 'sent during the drain' }]);
        expect(pushed).toEqual([]);
        // the turn is over: a send now is refused, and the caller starts the next turn
        expect(turn.send('too late')).toBeNull();
      } finally {
        release();
        scripted = null;
      }
    });
  });

  // Medium tier (a bug seen live). Bug caught: a cancel made while the CLI was still starting (an
  // interrupt arriving a second after the turn it stops began) sent before the CLI had taken the
  // turn's first message, where it is lost and the turn runs to its end, instead of being held
  // until that message starts.
  test('holds a cancel made before the first message starts until it does', async () => {
    seen.length = 0;
    scripted = async function* (prompt) {
      const first = await prompt.next();
      if (first.done === true) return;
      yield init(SONNET_5_5);
      await Bun.sleep(20);
      seen.push('started');
      yield lifecycle(first.value.uuid ?? '', 'started');
      await Bun.sleep(20);
      yield result({ terminal_reason: 'aborted_streaming', modelUsage: { [SONNET_5_5]: used() } });
    };
    // the cancel comes while the CLI is being started: one before the spawn ends the turn there
    // (stopBeforeSpawn.ts), with nothing to hold
    let turn: Turn | null = null;
    onStartup = async () => {
      turn?.cancel();
      return Promise.resolve();
    };
    try {
      turn = run('hello', { userId, id: crypto.randomUUID() }, options, {
        emit: () => undefined,
      });
      expect((await turn.done).cancelled).toBe(true);
      expect(seen).toEqual(['started', 'interrupt']);
    } finally {
      scripted = null;
      onStartup = null;
    }
  });
});

describe("a turn's tool calls", () => {
  const cwd = '/workspaces/7/app';
  const at = (ms: number): string => new Date(Date.UTC(2026, 9, 31, 6, 0, 0, ms)).toISOString();

  // One tool call as the CLI streams it and as it stores it: the stored entry repeats the stream
  // message's uuid, timestamp and content, and adds its own fields (cwd).
  const call = (id: string, name: string, input: Record<string, unknown>, ms: number) => {
    const shared = {
      uuid: crypto.randomUUID(),
      timestamp: at(ms),
      message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] },
    };
    return {
      live: { type: 'assistant', ...shared, parent_tool_use_id: null, session_id: 'unused' },
      stored: { type: 'assistant', ...shared, cwd, isSidechain: false },
    };
  };

  // A tool's answer: the stream's tool_use_result is the stored entry's toolUseResult, and an MCP
  // result's _meta is stored as mcpMeta (both as a live CLI run sent and stored them).
  const answer = (
    id: string,
    content: unknown,
    ms: number,
    { isError = false, meta }: { isError?: boolean; meta?: Record<string, unknown> } = {},
  ) => {
    const shared = {
      uuid: crypto.randomUUID(),
      timestamp: at(ms),
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }],
      },
    };
    return {
      live: {
        type: 'user',
        ...shared,
        parent_tool_use_id: null,
        session_id: 'unused',
        tool_use_result: meta === undefined ? content : { content, _meta: meta },
      },
      stored: {
        type: 'user',
        ...shared,
        cwd,
        toolUseResult: content,
        ...(meta === undefined ? {} : { mcpMeta: { _meta: meta } }),
      },
    };
  };

  // Medium tier (a turn's events and the transcript route's entries for them). Bug caught: a tool
  // call or result missing from the live events or from a reloaded transcript; the two disagreeing
  // on a label, start time, duration, ok or output, so a page that reloads shows other steps than
  // it showed live; a subagent's calls shown as the session's own; the dispatch result not naming
  // its child session live or after a reload; a call's whole input sent. And the turn's end not
  // carrying its time and tokens, or counting only the uncached input (a few tokens on a cached
  // turn) as the input. And an agent's report handed back by wait_for_agents cut at the 2,048
  // characters any other output is cut to, live or after a reload, so its end never shows. And a
  // call announced only once its whole input has streamed, so a long dispatch brief leaves the page
  // showing nothing for the tens of seconds the model spends writing it (seen live).
  test('sends each call and its result live, and a reload returns the same entries', async () => {
    const sessionId = crypto.randomUUID();
    const child = crypto.randomUUID();
    const report = `Session ${child}: finished. Ran 21.2 s, used 19,487 tokens (input 9, output 4,000, cache read 15,000, cache write 478).\nIts closing reply:\n${'The work, at length. '.repeat(200)}\n- [x] done: the last line`;
    const steps = [
      call(
        'toolu_bash',
        'Bash',
        { command: 'bun test server/test/x.test.ts\necho done', description: 'Run tests' },
        0,
      ),
      answer('toolu_bash', 'x'.repeat(3000), 1500, { isError: true }),
      call('toolu_read', 'Read', { file_path: `${cwd}/.claude/plans/x.md` }, 1600),
      answer(
        'toolu_read',
        [
          { type: 'text', text: 'line one' },
          { type: 'text', text: 'line two' },
        ],
        1650,
      ),
      call(
        'toolu_dispatch',
        'mcp__hub__dispatch_agent',
        { agentId: 3, projectId: 1, text: 'the whole private task' },
        2000,
      ),
      answer('toolu_dispatch', [{ type: 'text', text: `sessionId: ${child}` }], 2200, {
        meta: { 'hub/childSessionId': child },
      }),
      call('toolu_wait', 'mcp__hub__wait_for_agents', { sessionIds: [child] }, 2300),
      answer('toolu_wait', [{ type: 'text', text: report }], 2400),
    ];
    // a subagent's own call, which its parent_tool_use_id marks and the main transcript never holds
    const inSubagent = {
      ...call('toolu_inner', 'Read', { file_path: '/elsewhere' }, 2100).live,
      parent_tool_use_id: 'toolu_task',
    };
    // the model starting to write the dispatch call, long before its whole input has streamed
    const dispatchBegun = {
      type: 'stream_event',
      parent_tool_use_id: null,
      uuid: crypto.randomUUID(),
      session_id: 'unused',
      event: {
        type: 'content_block_start',
        index: 1,
        content_block: {
          type: 'tool_use',
          id: 'toolu_dispatch',
          name: 'mcp__hub__dispatch_agent',
          input: {},
        },
      },
    };
    streamed = [
      { ...init(SONNET_5_5), cwd },
      ...steps.slice(0, 4).map((step) => step.live),
      dispatchBegun,
      ...steps.slice(4, 5).map((step) => step.live),
      inSubagent,
      ...steps.slice(5).map((step) => step.live),
      result({
        duration_ms: 2500,
        modelUsage: {
          [SONNET_5_5]: { ...used(), cacheReadInputTokens: 100, cacheCreationInputTokens: 7 },
        },
      }),
    ];
    const events: Array<SessionEvent> = [];
    await run('hello', { userId, id: sessionId }, options, {
      emit: (event) => events.push(event),
    }).done;

    const live = events
      .filter((event) => event.type === 'toolUse' || event.type === 'toolResult')
      .map(({ sessionId: _, ...event }) => event);
    expect(live).toEqual([
      {
        type: 'toolUse',
        id: 'toolu_bash',
        name: 'Bash',
        label: 'bun test server/test/x.test.ts',
        startedAt: at(0),
      },
      {
        type: 'toolResult',
        id: 'toolu_bash',
        ok: false,
        output: 'x'.repeat(2048),
        durationMs: 1500,
      },
      {
        type: 'toolUse',
        id: 'toolu_read',
        name: 'Read',
        label: 'Read .claude/plans/x.md',
        startedAt: at(1600),
      },
      {
        type: 'toolResult',
        id: 'toolu_read',
        ok: true,
        output: 'line one\nline two',
        durationMs: 50,
      },
      // announced as the model begins writing it, by name alone, then again once it is whole
      {
        type: 'toolUse',
        id: 'toolu_dispatch',
        name: 'mcp__hub__dispatch_agent',
        label: 'dispatch_agent',
        startedAt: expect.any(String),
      },
      {
        type: 'toolUse',
        id: 'toolu_dispatch',
        name: 'mcp__hub__dispatch_agent',
        label: 'dispatch_agent agent 3',
        startedAt: at(2000),
      },
      {
        type: 'toolResult',
        id: 'toolu_dispatch',
        ok: true,
        output: `sessionId: ${child}`,
        durationMs: 200,
        childSessionId: child,
      },
      {
        type: 'toolUse',
        id: 'toolu_wait',
        name: 'mcp__hub__wait_for_agents',
        label: 'wait_for_agents',
        startedAt: at(2300),
      },
      { type: 'toolResult', id: 'toolu_wait', ok: true, output: report, durationMs: 100 },
    ]);
    expect(report.length).toBeGreaterThan(2048);
    expect(JSON.stringify(events)).not.toContain('the whole private task');
    expect(events.at(-1)).toMatchObject({
      type: 'turnEnd',
      durationMs: 2500,
      inputTokens: 117,
      outputTokens: 5,
    });

    const { default: Session } = await import('../database/models/Session');
    const { sessionStore } = await import('../modules/claude/sessionStore');
    const { findTranscript } = await import('../modules/sessions/transcript');
    await Session.update({ userId }, { where: { id: sessionId } });
    await sessionStore.append(
      { projectKey: 'unused', sessionId },
      steps.map((step) => step.stored),
    );
    const reloaded = (await findTranscript(userId, sessionId, {})).messages.map(
      ({ index: _, ...entry }) => entry,
    );
    // a reload holds each call once, as its last announcement named it
    expect(reloaded).toEqual(
      live.filter((event) => !('label' in event) || event.label !== 'dispatch_agent'),
    );
  });
});

describe("a turn's usage row", () => {
  // High tier (money). Bug caught: startTurn recording a resumed process's cumulative modelUsage
  // against the session's latest total instead of the totals the process was handed, so a turn
  // started before the previous turn's cost-state was stored was recorded whole.
  test('holds the result share over the transcript the CLI was handed, not the latest total', async () => {
    const { default: Session } = await import('../database/models/Session');
    const { default: Usage } = await import('../database/models/Usage');
    const { sessionStore } = await import('../modules/claude/sessionStore');
    const id = crypto.randomUUID();
    await Session.create({ id, accountId, userId, parentSessionId: null });
    const cumulative = (cost: number, cacheRead: number): Record<string, unknown> => ({
      ...used(),
      inputTokens: 0,
      outputTokens: 0,
      cacheReadInputTokens: cacheRead,
      costUSD: cost,
    });
    // the store holds a newer cost-state than the one this process loads, as when the turn before
    // it has stored its totals after the process started: the fake loads first, then the store grows
    await sessionStore.append({ projectKey: 'unused', sessionId: id }, [
      { type: 'cost-state', modelUsage: { [SONNET_5_5]: cumulative(0.5, 700_000) } },
    ]);
    onStartup = async (startOptions) => {
      const store = startOptions['sessionStore'] as typeof sessionStore;
      await store.load({ projectKey: 'unused', sessionId: id });
      await sessionStore.append({ projectKey: 'unused', sessionId: id }, [
        { type: 'cost-state', modelUsage: { [SONNET_5_5]: cumulative(0.9, 900_000) } },
      ]);
    };
    try {
      streamed = [
        init(SONNET_5_5),
        result({ modelUsage: { [SONNET_5_5]: cumulative(0.508, 756_000) } }),
      ];
      await run('hello', { userId, id, resume: true }, options, { emit: () => undefined }).done;
    } finally {
      onStartup = null;
    }
    const rows = await Usage.findAll({ where: { sessionId: id } });
    expect(rows.map((r) => [r.costMicros, r.cacheReadTokens])).toEqual([[8_000, 56_000]]);
  });

  // High tier (money, and the turn's outcome). Bug caught: the late turn the CLI runs after a
  // turn's result going unrecorded (its spend in no usage row), turnEnd reporting one result's
  // duration beside another's tokens, and a clean late turn hiding the first turn's error.
  test('a drained run records a row per result and reports the worst outcome of them all', async () => {
    const { default: Session } = await import('../database/models/Session');
    const { default: Usage } = await import('../database/models/Usage');
    const { sessionStore } = await import('../modules/claude/sessionStore');
    const id = crypto.randomUUID();
    await Session.create({ id, accountId, userId, parentSessionId: null });
    const cumulative = (cost: number, cacheRead: number): Record<string, unknown> => ({
      ...used(),
      inputTokens: 0,
      outputTokens: 0,
      cacheReadInputTokens: cacheRead,
      costUSD: cost,
    });
    await sessionStore.append({ projectKey: 'unused', sessionId: id }, [
      { type: 'cost-state', modelUsage: { [SONNET_5_5]: cumulative(0.5, 700_000) } },
    ]);
    onStartup = async (startOptions) => {
      await (startOptions['sessionStore'] as typeof sessionStore).load({
        projectKey: 'unused',
        sessionId: id,
      });
    };
    const [errored, clean] = [crypto.randomUUID(), crypto.randomUUID()];
    const lifecycle = (uuid: string, state: string): Record<string, unknown> => ({
      type: 'command_lifecycle',
      command_uuid: uuid,
      state,
    });
    let turn: Turn | null = null;
    scripted = async function* (prompt) {
      const first = await prompt.next();
      if (first.done === true) return;
      yield init(SONNET_5_5);
      yield lifecycle(first.value.uuid ?? '', 'started');
      const late = turn?.send('late notice') ?? '';
      yield lifecycle(late, 'queued');
      yield result({
        uuid: errored,
        subtype: 'error_during_execution',
        is_error: true,
        terminal_reason: 'max_turns',
        duration_ms: 100,
        modelUsage: { [SONNET_5_5]: cumulative(0.508, 756_000) },
      });
      yield lifecycle(late, 'started');
      yield lifecycle(late, 'completed');
      yield result({
        uuid: clean,
        duration_ms: 250,
        modelUsage: { [SONNET_5_5]: cumulative(0.516, 812_000) },
      });
      while ((await prompt.next()).done !== true) {
        // drains the channel to its end
      }
    };
    try {
      const events: Array<SessionEvent> = [];
      turn = run('hello', { userId, id, resume: true }, options, {
        emit: (event) => events.push(event),
      });
      await turn.done;
      expect(events.at(-1)).toMatchObject({
        type: 'turnEnd',
        resultUuid: clean,
        isError: true,
        cancelled: false,
        terminalReason: 'max_turns',
        durationMs: 350,
        inputTokens: 112_000,
      });
    } finally {
      scripted = null;
      onStartup = null;
    }
    const rows = await Usage.findAll({ where: { sessionId: id }, order: [['id', 'ASC']] });
    expect(rows.map((r) => [r.resultUuid, r.costMicros, r.cacheReadTokens])).toEqual([
      [errored, 8_000, 56_000],
      [clean, 8_000, 56_000],
    ]);
  });
});

describe("a turn's account", () => {
  // High tier (money, authz). Bug caught: a session id of another user run (its transcript loaded,
  // its row rewritten onto this user's account) instead of refused as not found; a resumed session
  // refused, or still billed to its first account, after its account changed between turns; an
  // earlier turn's usage moved onto the new account.
  test("refuses another user's session, and follows the account from one turn to the next", async () => {
    const { default: Session } = await import('../database/models/Session');
    const { default: Usage } = await import('../database/models/Usage');
    const { default: User } = await import('../database/models/User');
    const { createAccount } = await import('../modules/secrets/accounts');
    const other = await User.create({ email: 'o@test.local', password: 'unused', name: 'O' });
    const theirs = await createAccount(other.id, { name: 'Theirs', token: 'sk-ant-oat01-theirs' });
    const foreign = crypto.randomUUID();
    await Session.create({ id: foreign, accountId: theirs.id, userId: other.id });
    streamed = [init(SONNET_5_5), result({ modelUsage: { [SONNET_5_5]: used() } })];
    const events: Array<SessionEvent> = [];
    await expect(
      run('hello', { userId, id: foreign, resume: true }, options, {
        emit: (event) => events.push(event),
      }).done,
    ).rejects.toThrow('No such session');
    expect(events).toEqual([{ type: 'error', message: 'No such session', sessionId: foreign }]);
    expect((await Session.findByPk(foreign))?.accountId).toBe(theirs.id);

    const second = await createAccount(userId, { name: 'Second', token: 'sk-ant-oat01-second' });
    const id = crypto.randomUUID();
    await Session.create({ id, accountId, userId });
    const turnOn = async (): Promise<void> => {
      streamed = [init(SONNET_5_5), result({ modelUsage: { [SONNET_5_5]: used() } })];
      await run('hello', { userId, id, resume: true }, options, { emit: () => undefined }).done;
    };
    await turnOn();
    await Session.update({ pinnedAccountId: second.id }, { where: { id } });
    await turnOn();
    const rows = await Usage.findAll({ where: { sessionId: id }, order: [['id', 'ASC']] });
    expect(rows.map((row) => row.accountId)).toEqual([accountId, second.id]);
    expect((await Session.findByPk(id))?.accountId).toBe(second.id);
  });
});

describe("a turn's scrubbing", () => {
  const GIT = 'ghp_scrubbedtoken0123';
  const MARK = '[secret: GitHub token]';
  const streamEvent = (event: Record<string, unknown>): Record<string, unknown> => ({
    type: 'stream_event',
    parent_tool_use_id: null,
    uuid: crypto.randomUUID(),
    session_id: 'unused',
    event,
  });
  const delta = (text: string): Record<string, unknown> =>
    streamEvent({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
  const textStart = streamEvent({
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'text', text: '' },
  });

  beforeAll(async () => {
    const { createSecret } = await import('../modules/secrets/store');
    await createSecret(userId, { kind: 'git', value: GIT });
  });

  // High tier (secrets). Bug caught: a secret value reaching a client in an answer streamed across
  // two deltas, in a tool's result, or in the turn's blocks (what a run stores as its reply); the
  // transcript the CLI mirrors stored with the value; or a row stored before the value was saved
  // (written straight into sessionMessages, past the scrubbing store) handed back to the CLI with it
  // on a resume, which only the store's load can catch.
  test('keeps the user’s secret values out of the events, the blocks and the stored transcript', async () => {
    const { default: SessionMessage } = await import('../database/models/SessionMessage');
    const { default: Session } = await import('../database/models/Session');
    const { sessionStore } = await import('../modules/claude/sessionStore');
    const id = crypto.randomUUID();
    const key = { projectKey: 'unused', sessionId: id };
    await Session.create({ id, accountId, userId });
    await sessionStore.append(key, [
      { type: 'user', uuid: crypto.randomUUID(), message: { role: 'user', content: `old ${GIT}` } },
    ]);
    expect(JSON.stringify(await SessionMessage.findAll({ where: { sessionId: id } }))).toContain(
      GIT,
    );
    const loaded: { entries: unknown } = { entries: null };
    onStartup = async (startOptions) => {
      const store = startOptions['sessionStore'] as typeof sessionStore;
      loaded.entries = await store.load(key);
      await store.append(key, [
        {
          type: 'user',
          uuid: crypto.randomUUID(),
          message: { role: 'user', content: `use ${GIT}` },
        },
      ]);
    };
    streamed = [
      init(SONNET_5_5),
      textStart,
      delta(`the token is ${GIT.slice(0, 10)}`),
      delta(`${GIT.slice(10)} and nothing else`),
      streamEvent({ type: 'content_block_stop', index: 0 }),
      {
        type: 'assistant',
        uuid: crypto.randomUUID(),
        parent_tool_use_id: null,
        session_id: 'unused',
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'toolu_env', name: 'Bash', input: { command: 'env' } }],
        },
      },
      {
        type: 'user',
        uuid: crypto.randomUUID(),
        parent_tool_use_id: null,
        session_id: 'unused',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'toolu_env', content: `GH=${GIT}` }],
        },
        tool_use_result: `GH=${GIT}`,
      },
      result({ modelUsage: { [SONNET_5_5]: used() } }),
    ];
    const events: Array<SessionEvent> = [];
    try {
      const turn = run('hello', { userId, id, resume: true }, options, {
        emit: (event) => events.push(event),
      });
      const done = await turn.done;
      expect(done.blocks).toEqual([
        { kind: 'answer', text: `the token is ${MARK} and nothing else` },
      ]);
    } finally {
      onStartup = null;
    }
    const answer = events.flatMap((event) => (event.type === 'answer' ? [event.text] : []));
    expect(answer.join('')).toBe(`the token is ${MARK} and nothing else`);
    expect(events.find((event) => event.type === 'toolResult')).toMatchObject({
      output: `GH=${MARK}`,
    });
    expect(JSON.stringify(loaded)).toContain(`old ${MARK}`);
    // every row but the one written past the store, which the load above was shown to scrub
    const stored = (await SessionMessage.findAll({ where: { sessionId: id } })).filter(
      (row) => !JSON.stringify(row).includes('old '),
    );
    for (const text of [JSON.stringify(events), JSON.stringify(loaded), JSON.stringify(stored)]) {
      expect(text).not.toContain(GIT);
    }
    expect(JSON.stringify(stored)).toContain(`use ${MARK}`);
  });

  /*
   * High tier (secrets). Bug caught, one per row: a value the label's 120-character cut splits, or
   * the output's 2,048-character cut, shown in part (the part before the cut no longer matches the
   * value, so scrubbing after the cut misses it), live or on the reload of a row stored before the
   * value was saved (the reload cuts in SQL first). The visible part checked is the value's first
   * eight characters, which a cut at the boundary would leave.
   */
  test.each([
    [
      'a label cut at 120',
      { command: `${'a'.repeat(110)}${GIT}${'c'.repeat(5000)}` },
      'x',
      'label',
      `${'a'.repeat(110)}${MARK}`.slice(0, 120),
    ],
    [
      'an output cut at 2048',
      { command: 'env' },
      `${'b'.repeat(2040)}${GIT}${'c'.repeat(100)}`,
      'output',
      `${'b'.repeat(2040)}${MARK}`.slice(0, 2048),
    ],
  ])(
    '%s is scrubbed before the cut, live and on reload',
    async (_case, input, output, field, expected) => {
      const { sessionStore } = await import('../modules/claude/sessionStore');
      const { findTranscript } = await import('../modules/sessions/transcript');
      const id = crypto.randomUUID();
      const call = {
        type: 'assistant',
        uuid: crypto.randomUUID(),
        timestamp: '2026-11-03T10:00:00.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'toolu_cut', name: 'Bash', input }],
        },
      };
      const answered = {
        type: 'user',
        uuid: crypto.randomUUID(),
        timestamp: '2026-11-03T10:00:01.000Z',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'toolu_cut', content: output }],
        },
      };
      streamed = [
        init(SONNET_5_5),
        { ...call, parent_tool_use_id: null, session_id: 'unused' },
        { ...answered, parent_tool_use_id: null, session_id: 'unused', tool_use_result: output },
        result({ modelUsage: { [SONNET_5_5]: used() } }),
      ];
      const events: Array<SessionEvent> = [];
      await run('hello', { userId, id }, options, { emit: (event) => events.push(event) }).done;
      // the rows as an older hub stored them, unscrubbed, straight through the unwrapped store
      await sessionStore.append({ projectKey: 'unused', sessionId: id }, [call, answered]);
      const reloaded = (await findTranscript(userId, id, {})).messages;
      const kind = field === 'label' ? 'toolUse' : 'toolResult';
      const shown = [
        events.findLast((event) => event.type === kind),
        reloaded.find((entry) => entry.type === kind),
      ].map((entry) => (entry as Record<string, unknown> | undefined)?.[field]);
      expect(shown).toEqual([expected, expected]);
      expect(JSON.stringify([events, reloaded])).not.toContain(GIT.slice(0, 8));
    },
  );

  // High tier (secrets). Bug caught: a turn whose stream dies mid-block drops the tail its
  // redaction held back, so the live view loses the end of the answer the transcript keeps; or the
  // tail sent after the terminal error, where no client reads it.
  test('a stream that dies mid-block still sends the held tail, before the error', async () => {
    scripted = async function* () {
      yield init(SONNET_5_5);
      yield textStart;
      yield delta('the token starts ghp_scr');
      throw new Error('the CLI went away');
    };
    const events: Array<SessionEvent> = [];
    const error = spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await expect(
        run('hello', { userId, id: crypto.randomUUID() }, options, {
          emit: (event) => events.push(event),
        }).done,
      ).rejects.toThrow('the CLI went away');
    } finally {
      scripted = null;
      error.mockRestore();
    }
    expect(
      events
        .filter((event) => event.type === 'answer' || event.type === 'error')
        .map((event) => (event.type === 'answer' ? event.text : event.type)),
    ).toEqual(['the token starts ', 'ghp_scr', 'error']);
  });

  // High tier (secrets). Bug caught: the snapshots a page that subscribes mid-turn is sent (a block
  // that closed and the one still open) carrying a secret value the live deltas scrubbed, the start
  // of one the redaction still holds back, or another session's id.
  test('the block snapshots are scrubbed as the deltas are, and stamped with their session', async () => {
    const gate = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    const stop = streamEvent({ type: 'content_block_stop', index: 0 });
    scripted = async function* () {
      yield init(SONNET_5_5);
      yield textStart;
      yield delta(`the token is ${GIT.slice(0, 10)}`);
      yield delta(GIT.slice(10));
      yield stop;
      yield textStart;
      yield delta('the next starts ghp_scr');
      reached.resolve();
      await gate.promise;
      yield stop;
      yield result({ modelUsage: { [SONNET_5_5]: used() } });
    };
    const id = crypto.randomUUID();
    const events: Array<SessionEvent> = [];
    try {
      const turn = run('hello', { userId, id }, options, { emit: (event) => events.push(event) });
      await reached.promise;
      // the stream's last delta is handled before the generator is pulled again
      await Bun.sleep(0);
      const snapshots = turn.blockSnapshots?.() ?? [];
      gate.resolve();
      await turn.done;
      const sent = events.flatMap((event) => (event.type === 'answer' ? [event.text] : []));
      expect(snapshots).toEqual([
        {
          type: 'blockSnapshot',
          kind: 'answer',
          block: 0,
          text: `the token is ${MARK}`,
          open: false,
          sessionId: id,
        },
        {
          type: 'blockSnapshot',
          kind: 'answer',
          block: 1,
          text: 'the next starts ',
          open: true,
          sessionId: id,
        },
      ]);
      expect(sent.join('').startsWith(`the token is ${MARK}the next starts `)).toBe(true);
      expect(JSON.stringify(snapshots)).not.toContain(GIT.slice(0, 8));
    } finally {
      gate.resolve();
      scripted = null;
    }
  });
});

describe("a turn's services", () => {
  const MARK_URL = '[secret: DATABASE_URL]';
  const MARK_PASSWORD = '[secret: DB_PASSWORD]';
  let fake: FakeDaemon;
  let restoreEnv = (): void => undefined;
  let toolchainsRoot = '';
  let shop = 0;
  let holders: () => Array<string> = () => [];
  let instanceId = 0;
  // the services module's clock and health poll here: a start waits on no real timer
  const clock = fakeClock();
  const POLL_MS = 7;
  const streamEvent = (event: Record<string, unknown>): Record<string, unknown> => ({
    type: 'stream_event',
    parent_tool_use_id: null,
    uuid: crypto.randomUUID(),
    session_id: 'unused',
    event,
  });
  const delta = (text: string): Record<string, unknown> =>
    streamEvent({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });

  beforeAll(async () => {
    fake = await startFakeDaemon();
    toolchainsRoot = await mkdtemp(join(tmpdir(), 'turn-notices-toolchains-'));
    restoreEnv = setEnv({ SERVICES_SOCKET: fake.socket, TOOLCHAINS_ROOT: toolchainsRoot });
    const services = await import('../modules/services/services');
    services.useServiceCatalog(createFakeServers().registry, { clock, pollMs: POLL_MS });
    const { updateServiceSettings } = await import('../modules/services/settings');
    const { default: Project } = await import('../database/models/Project');
    await updateServiceSettings('postgres', { enabled: true });
    shop = (
      await Project.create({
        userId,
        name: 'Shop',
        githubUrl: null,
        workspacePath: `/workspaces/${crypto.randomUUID()}`,
      })
    ).id;
    const view = await services.serviceAttachments().attach(userId, shop, { service: 'postgres' });
    instanceId = view.instance.id;
    holders = () => services.serviceInstances().leaseHolders(view.instance.id);
  });

  afterAll(async () => {
    const { serviceInstances } = await import('../modules/services/services');
    serviceInstances().close();
    await fake.stop();
    restoreEnv();
    await rm(toolchainsRoot, { recursive: true, force: true });
  });

  const shopSession = async (): Promise<string> => {
    const { default: Session } = await import('../database/models/Session');
    const id = crypto.randomUUID();
    await Session.create({ id, accountId, userId, projectId: shop });
    return id;
  };

  // High tier (a generated password). Bug caught: the service's password, or the connection URL
  // that holds it, reaching a client in an answer streamed across deltas or in a tool's result, or
  // stored in the transcript, as written; the password shown under its sealed secret's name rather
  // than the variable the agent knows it by; the lease not held while the CLI runs, or kept after
  // the turn's normal end.
  test('scrubs the URL and the password from the events and the transcript, and ends the lease', async () => {
    const { default: SessionMessage } = await import('../database/models/SessionMessage');
    const { sessionStore } = await import('../modules/claude/sessionStore');
    const id = await shopSession();
    const given = { url: '', password: '', holders: [] as Array<string> };
    onStartup = async (startOptions) => {
      const env = startOptions['env'] as Record<string, string>;
      given.url = env['DATABASE_URL'] ?? '';
      given.password = env['DB_PASSWORD'] ?? '';
      given.holders = holders();
      const store = startOptions['sessionStore'] as typeof sessionStore;
      await store.append({ projectKey: 'unused', sessionId: id }, [
        {
          type: 'user',
          uuid: crypto.randomUUID(),
          message: { role: 'user', content: `use ${given.url} or ${given.password}` },
        },
      ]);
      streamed = [
        init(SONNET_5_5),
        streamEvent({
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' },
        }),
        delta(`url ${given.url.slice(0, 20)}`),
        delta(`${given.url.slice(20)} and ${given.password}`),
        streamEvent({ type: 'content_block_stop', index: 0 }),
        {
          type: 'assistant',
          uuid: crypto.randomUUID(),
          parent_tool_use_id: null,
          session_id: 'unused',
          message: {
            role: 'assistant',
            content: [
              { type: 'tool_use', id: 'toolu_env', name: 'Bash', input: { command: 'env' } },
            ],
          },
        },
        {
          type: 'user',
          uuid: crypto.randomUUID(),
          parent_tool_use_id: null,
          session_id: 'unused',
          message: {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'toolu_env',
                content: `DB_PASSWORD=${given.password}`,
              },
            ],
          },
          tool_use_result: `DB_PASSWORD=${given.password}`,
        },
        result({ modelUsage: { [SONNET_5_5]: used() } }),
      ];
    };
    const events: Array<SessionEvent> = [];
    try {
      await run('hello', { userId, id }, options, { emit: (event) => events.push(event) }).done;
    } finally {
      onStartup = null;
    }
    expect(given.password.length).toBeGreaterThan(16);
    expect(given.holders).toEqual([`project:${shop}:session:${id}`]);
    expect(holders()).toEqual([]);
    const answer = events.flatMap((event) => (event.type === 'answer' ? [event.text] : []));
    expect(answer.join('')).toBe(`url ${MARK_URL} and ${MARK_PASSWORD}`);
    expect(events.find((event) => event.type === 'toolResult')).toMatchObject({
      output: `DB_PASSWORD=${MARK_PASSWORD}`,
    });
    const stored = JSON.stringify(await SessionMessage.findAll({ where: { sessionId: id } }));
    expect(stored).toContain(`use ${MARK_URL} or ${MARK_PASSWORD}`);
    for (const text of [JSON.stringify(events), stored]) expect(text).not.toContain(given.password);
  });

  /*
   * Holds the instance's next start in its health poll (the container never reports healthy), so a
   * turn launched now waits on it; `polling` resolves once the start sleeps in that poll on the fake
   * clock, and `finish` lets the container come up healthy and the start finish, with no real timer.
   */
  const coldStart = async (): Promise<{
    polling: Promise<void>;
    finish: () => Promise<ServiceInstanceView>;
  }> => {
    const { serviceInstances } = await import('../modules/services/services');
    const instances = serviceInstances();
    await instances.stop(instanceId).done;
    fake.behaviour.health = 'never';
    return {
      polling: clock.whenSet(POLL_MS),
      finish: async () => {
        fake.behaviour.health = 'healthy';
        for (const container of fake.containers.values()) container.health = 'healthy';
        const finished = instances.ensureRunning(instanceId);
        clock.advance(POLL_MS);
        return finished;
      },
    };
  };

  // High tier (a Stop before the agent spawns). Bug caught: a Stop while the turn waits for its
  // database to start doing nothing until the start ends (a minute, ten with an image pull) and the
  // turn then running or ending as an error rather than stopped; the lease kept after the Stop; the
  // start abandoned, or left with no idle timer, once nobody waits on it.
  test('a Stop while its database starts ends the turn stopped at once, and the start goes on', async () => {
    const { serviceInstances } = await import('../modules/services/services');
    const instances = serviceInstances();
    const cold = await coldStart();
    let spawned = false;
    onStartup = async () => {
      spawned = true;
      return Promise.resolve();
    };
    const events: Array<SessionEvent> = [];
    try {
      const id = await shopSession();
      const turn = run('hello', { userId, id }, options, { emit: (event) => events.push(event) });
      // the turn holds its lease and waits on a start under way
      await cold.polling;
      expect([holders(), (await instances.find(instanceId)).state]).toEqual([
        [`project:${shop}:session:${id}`],
        'starting',
      ]);
      turn.cancel();
      const ended = await turn.done;
      expect([
        ended.cancelled,
        ended.isError,
        spawned,
        holders(),
        (await instances.find(instanceId)).state,
        events.filter((event) => event.type === 'error'),
      ]).toEqual([true, false, false, [], 'starting', []]);
      expect(events.find((event) => event.type === 'turnEnd')).toMatchObject({ cancelled: true });
      // the container comes up healthy now: the start the turn left finishes on its own
      const view = await cold.finish();
      expect([view.state, view.leases, view.idleStopAt !== null]).toEqual(['running', 0, true]);
    } finally {
      await cold.finish();
      onStartup = null;
    }
  });

  // High tier (no message lost). Bug caught: an interrupt that stops a turn still waiting for its
  // database dropping the turn's first message and what was sent into it meanwhile (the model never
  // received either, and neither is in the transcript), leaving their senders noted for good, or
  // starting the next turn with the hub's "your step was interrupted" note for a step the model
  // never saw.
  test('an interrupt before its agent starts carries the first message and what was sent meanwhile', async () => {
    const turns = await import('../modules/sessions/turns');
    const { startInterrupted } = await import('../modules/sessions/startInterrupted');
    const { takeSender } = await import('../modules/claude/sessionStore');
    const cold = await coldStart();
    const id = await shopSession();
    const owned = { sessionId: id, userId, agentId: 0 };
    const events: Array<SessionEvent> = [];
    const next: Array<{ prompt: unknown; carried: Array<string> }> = [];
    let first: Turn | null = null;
    const start: StartTurn = (prompt, resume, carried, ids) => {
      if (first !== null) {
        next.push({ prompt, carried });
        return { send: () => null, cancel: () => undefined, done: first.done };
      }
      first = run(prompt, { userId, id, resume }, options, {
        emit: (event) => events.push(event),
        carried,
        ...ids,
      });
      return first;
    };
    let openingId = '';
    try {
      turns.deliver(
        { ...owned, from: 'session-a', onSent: (sent) => (openingId = sent) },
        'run the tests',
        start,
        true,
      );
      await cold.polling;
      const during = turns.sendInto(id, 'use the fixtures', 'session-b') ?? '';
      const stopped = await turns.stopTurn(id);
      if (stopped === null) throw new Error('no turn was running');
      startInterrupted(stopped, {
        ...owned,
        text: 'only the unit tests',
        start,
        emit: (event) => events.push(event),
        onSent: undefined,
        from: null,
      });
      expect(next).toEqual([
        {
          prompt: ['run the tests', 'use the fixtures', 'only the unit tests'],
          carried: [openingId, during],
        },
      ]);
      expect([
        events.some((event) => event.type === 'turnInterrupted'),
        takeSender(openingId),
        takeSender(during),
        holders(),
      ]).toEqual([false, null, null, []]);
    } finally {
      await cold.finish();
    }
  });

  // High tier (no message lost). Bug caught: an interrupt with no text of a turn still waiting for
  // its database (a second one, started by an earlier interrupt) taken for a bare stop because
  // nothing was sent meanwhile, so its first message, which the model never received, is dropped;
  // or the ids that opening carried for the turn before it (whose messages it holds) left off the
  // next turn, so their senders are never told the messages were delivered.
  test('a textless interrupt before its agent starts brings back the opening, with the ids it carried', async () => {
    const turns = await import('../modules/sessions/turns');
    const { startInterrupted } = await import('../modules/sessions/startInterrupted');
    const cold = await coldStart();
    const id = await shopSession();
    const owned = { sessionId: id, userId, agentId: 0 };
    const next: Array<{ prompt: unknown; carried: Array<string> }> = [];
    const openings: Array<string> = [];
    let current: Turn | null = null;
    // the first two turns run (each waits for the database); the third is only recorded
    const start: StartTurn = (prompt, resume, carried, ids) => {
      openings.push(ids.openingId);
      if (openings.length > 2) {
        next.push({ prompt, carried });
        return { send: () => null, cancel: () => undefined, done: new Promise(() => undefined) };
      }
      current = run(prompt, { userId, id, resume }, options, {
        emit: () => undefined,
        carried,
        ...ids,
      });
      return current;
    };
    const interrupt = async (text: string | null): Promise<'started' | 'stopped'> => {
      const stopped = await turns.stopTurn(id);
      if (stopped === null) throw new Error('no turn was running');
      return startInterrupted(stopped, {
        ...owned,
        text,
        start,
        emit: () => undefined,
        onSent: undefined,
        from: null,
      });
    };
    try {
      turns.deliver({ ...owned, from: 'session-a' }, 'run the tests', start, true);
      await cold.polling;
      expect(await interrupt('only the unit tests')).toBe('started');
      // the second turn has taken its lease and waits on the same start
      while (holders().length === 0) await Bun.sleep(1);
      expect(await interrupt(null)).toBe('started');
      const [first = '', second = ''] = openings;
      expect(next).toEqual([
        { prompt: ['run the tests', 'only the unit tests'], carried: [first, second] },
      ]);
    } finally {
      await cold.finish();
    }
  });

  // High tier (no message lost; a turn of a project with no services). Bug caught: a Stop that
  // lands while a turn with no services reads its secrets (no service wait to end it) seen only
  // once the CLI has started, so the agent runs a turn the owner stopped; or the turn ending without
  // handing back its first message and what was sent into it meanwhile.
  test('a Stop during a no-services turn’s secrets read ends it unopened, its messages handed back', async () => {
    let spawned = false;
    onStartup = async () => {
      spawned = true;
      return Promise.resolve();
    };
    try {
      const turn = run('hello', { userId, id: crypto.randomUUID() }, options, {
        emit: () => undefined,
      });
      const sent = turn.send('and this') ?? '';
      turn.cancel();
      const ended = await turn.done;
      expect([
        ended.cancelled,
        ended.isError,
        spawned,
        ended.unopened?.prompt,
        ended.undelivered,
      ]).toEqual([true, false, false, 'hello', [{ id: sent, text: 'and this' }]]);
    } finally {
      onStartup = null;
    }
  });

  // High tier (leases). Bug caught: a turn the owner stops keeping its lease, so the instance it
  // ran on never idles down.
  test('a turn that is stopped ends its lease', async () => {
    seen.length = 0;
    const during: Array<Array<string>> = [];
    scripted = async function* (prompt) {
      const first = await prompt.next();
      if (first.done === true) return;
      yield init(SONNET_5_5);
      yield { type: 'command_lifecycle', command_uuid: first.value.uuid ?? '', state: 'started' };
      during.push(holders());
      while (!seen.includes('interrupt')) await Bun.sleep(5);
      yield result({ terminal_reason: 'aborted_streaming', modelUsage: { [SONNET_5_5]: used() } });
    };
    try {
      const id = await shopSession();
      const turn = run('hello', { userId, id }, options, { emit: () => undefined });
      while (during.length === 0) await Bun.sleep(5);
      turn.cancel();
      expect((await turn.done).cancelled).toBe(true);
      expect([during, holders()]).toEqual([[[`project:${shop}:session:${id}`]], []]);
    } finally {
      scripted = null;
    }
  });
});
