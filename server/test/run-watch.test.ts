import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  jest,
  mock,
  spyOn,
  test,
} from 'bun:test';
import * as sdk from '@anthropic-ai/claude-agent-sdk';
import { Op } from 'sequelize';
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { RunOptions, startTurn, Turn, TurnResult } from '../modules/claude/execute';
import type { RunFailure } from '../modules/claude/runError';
import type { AgentReport } from '../modules/claude/tools/contract';
import type { SessionEvent } from '../../shared/validation/SessionEvent';
import { startScratchDatabase, TEST_CLAUDE_TOKEN } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * The run nudges and the stall watchdog (modules/claude/runWatch.ts) as a run lives through them:
 * the real startTurn, the real session and usage rows in a scratch database, the real settings
 * module, and the real turns and reports modules for what a dispatcher is told. Only the SDK's
 * `startup` is replaced, by a fake CLI the test feeds one message at a time, which reads the run's
 * prompt channel as the CLI does (so a nudge is seen exactly as the CLI would get it) and answers an
 * interrupt the way the test says. The clock is faked (bun's fake timers move setTimeout and
 * Date.now together), so nothing here sleeps.
 *
 * Medium tier (a run's behaviour). Seven tests where a Medium-tier unit gets about three, because the
 * brief named seven separate contracts and each catches a bug the others cannot: the run nudge's
 * clock (once per run, wait time left out, fresh per run), the context nudge's threshold and its
 * once per session, the note a dispatcher is given on a large context, the stall stop and what the
 * dispatcher is told, the stall's exemption for open tool calls (a Bash command and a wait), the
 * kill path when the agent does not wind down, and 0 turning each feature off.
 */

let db: ScratchDatabase;
let run: typeof startTurn;
let accountId: number;
let userId: number;
let settings: typeof import('../modules/settings/hubSettings');
let hubMessages: typeof import('../modules/sessions/hubMessage');
let laterNudge: typeof import('../modules/sessions/nudgeContent');

type Message = Record<string, unknown>;

/*
 * One fake CLI process. feed() hands it messages to stream; idle() resolves once it has streamed
 * everything fed so far and the turn has read it. prompts holds every user message the turn pushed
 * into it, in order. An interrupt is answered with a cancelled result unless `ignoresInterrupt`;
 * the turn's abort ends the stream with an error, as killing the process does.
 */
interface FakeCli {
  feed: (...messages: Array<Message>) => void;
  idle: () => Promise<void>;
  prompts: Array<SDKUserMessage>;
  // resolves with the next prompt pushed after the ones already seen
  nextPrompt: () => Promise<SDKUserMessage>;
  interrupts: number;
}

let current: FakeCli | null = null;
let ignoresInterrupt = false;

const createFake = (prompt: AsyncIterable<SDKUserMessage>, abort: AbortSignal): FakeCli => {
  const queue: Array<Message> = [];
  let wake: (() => void) | null = null;
  let idleWaiters: Array<() => void> = [];
  let promptWaiters: Array<(message: SDKUserMessage) => void> = [];
  const fake: FakeCli = {
    feed: (...messages) => {
      queue.push(...messages);
      wake?.();
    },
    idle: async () =>
      new Promise((resolve) => {
        idleWaiters.push(resolve);
      }),
    prompts: [],
    nextPrompt: async () =>
      new Promise((resolve) => {
        promptWaiters.push(resolve);
      }),
    interrupts: 0,
  };
  void (async () => {
    for await (const message of prompt) {
      fake.prompts.push(message);
      const waiting = promptWaiters;
      promptWaiters = [];
      for (const resolve of waiting) resolve(message);
    }
  })();
  abort.addEventListener('abort', () => wake?.());
  const stream = async function* (): AsyncGenerator<Message, void> {
    for (;;) {
      if (abort.aborted) throw new Error('The operation was aborted');
      const next = queue.shift();
      if (next !== undefined) {
        yield next;
        if (next['type'] === 'result') return;
        continue;
      }
      const waiting = idleWaiters;
      idleWaiters = [];
      for (const resolve of waiting) resolve();
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
      wake = null;
    }
  };
  return Object.assign(fake, { stream: stream() });
};

const used = (): Message => ({
  inputTokens: 10,
  outputTokens: 5,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
  webSearchRequests: 0,
  costUSD: 0.001,
  contextWindow: 200_000,
  maxOutputTokens: 64_000,
});

const result = (terminalReason: string): Message => ({
  type: 'result',
  subtype: 'success',
  is_error: false,
  terminal_reason: terminalReason,
  stop_reason: 'end_turn',
  result: '',
  duration_ms: 1,
  duration_api_ms: 1,
  num_turns: 1,
  total_cost_usd: 0.001,
  usage: {},
  modelUsage: { 'claude-haiku-5-5': used() },
  permission_denials: [],
  uuid: crypto.randomUUID(),
  session_id: 'unused',
});

const fakeStartup = async ({
  options,
}: {
  options: { abortController: AbortController };
}): Promise<unknown> => ({
  close: () => undefined,
  query: (prompt: AsyncIterable<SDKUserMessage>) => {
    const fake = createFake(prompt, options.abortController.signal) as FakeCli & {
      stream: AsyncGenerator<Message, void>;
    };
    current = fake;
    return Object.assign(fake.stream, {
      close: () => undefined,
      interrupt: async () => {
        fake.interrupts += 1;
        if (!ignoresInterrupt) fake.feed(result('aborted_streaming'));
        return Promise.resolve();
      },
    });
  },
});

const options: RunOptions = {
  model: 'haiku',
  effort: 'low',
  cwd: '/workspaces/unused',
  title: 'watch',
  tools: [],
  systemPrompt: '',
  context: [],
};

beforeAll(async () => {
  db = await startScratchDatabase();
  const { default: User } = await import('../database/models/User');
  const { createAccount } = await import('../modules/secrets/accounts');
  const user = await User.create({ email: 'w@test.local', password: 'unused', name: 'W' });
  userId = user.id;
  accountId = (await createAccount(userId, { name: 'Claude', token: TEST_CLAUDE_TOKEN })).id;
  await mock.module('@anthropic-ai/claude-agent-sdk', () => ({ ...sdk, startup: fakeStartup }));
  ({ startTurn: run } = await import('../modules/claude/execute'));
  settings = await import('../modules/settings/hubSettings');
  hubMessages = await import('../modules/sessions/hubMessage');
  laterNudge = await import('../modules/sessions/nudgeContent');
});

afterAll(async () => {
  await db.stop();
});

afterEach(() => {
  jest.useRealTimers();
  ignoresInterrupt = false;
  current = null;
});

const SECOND = 1000;

// Every feature off but the ones named, so each test sees only its own.
const only = async (values: {
  runNudgeSeconds?: number;
  contextNudgeLevels?: Array<number>;
  stallSeconds?: number;
}): Promise<void> => {
  await settings.updateHubSettings({
    runNudgeSeconds: 0,
    contextNudgeLevels: [],
    stallSeconds: 0,
    ...values,
  });
};

interface Started {
  turn: Turn;
  fake: FakeCli;
  events: Array<SessionEvent>;
  sessionId: string;
}

const lifecycle = (uuid: string): Message => ({
  type: 'command_lifecycle',
  command_uuid: uuid,
  state: 'started',
});

// Starts a turn and lets its first message start, so an interrupt can reach it.
const startRun = async (sessionId: string = crypto.randomUUID()): Promise<Started> => {
  const events: Array<SessionEvent> = [];
  current = null;
  const turn = run('hello', { userId, id: sessionId }, options, {
    emit: (event) => events.push(event),
  });
  return attach(turn, events, sessionId);
};

const attach = async (
  turn: Turn,
  events: Array<SessionEvent>,
  sessionId: string,
): Promise<Started> => {
  // the turn's database work runs on real I/O, which a query of our own waits behind
  while (current === null) await db.sequelize.query('SELECT 1');
  const fake: FakeCli = current;
  const first = fake.prompts[0] ?? (await fake.nextPrompt());
  fake.feed(
    { type: 'system', subtype: 'init', model: 'claude-haiku-5-5' },
    lifecycle(first.uuid ?? ''),
  );
  await fake.idle();
  return { turn, fake, events, sessionId };
};

const texts = (fake: FakeCli): Array<unknown> => fake.prompts.map((p) => p.message.content);

const toolUse = (id: string, name: string): Message => ({
  type: 'assistant',
  parent_tool_use_id: null,
  message: { content: [{ type: 'tool_use', id, name, input: {} }] },
});

const toolResult = (id: string): Message => ({
  type: 'user',
  parent_tool_use_id: null,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
});

const step = (input: number, cacheRead: number, cacheCreation: number): Array<Message> => [
  {
    type: 'stream_event',
    parent_tool_use_id: null,
    event: {
      type: 'message_start',
      message: {
        usage: {
          input_tokens: input,
          cache_read_input_tokens: cacheRead,
          cache_creation_input_tokens: cacheCreation,
          output_tokens: 1,
        },
      },
    },
  },
  {
    type: 'stream_event',
    parent_tool_use_id: null,
    event: { type: 'message_delta', usage: { output_tokens: 10 } },
  },
];

// A session row with its owner, as a dispatch writes one, for a run started through turns.ts, whose
// run is recorded against the session's user (sessions/runLog.ts).
const ownedSession = async (): Promise<string> => {
  const { default: Session } = await import('../database/models/Session');
  return (await Session.create({ id: crypto.randomUUID(), accountId, userId })).id;
};

const finish = async ({ turn, fake }: Started): Promise<void> => {
  fake.feed(result('completed'));
  await turn.done;
};

describe('the run time nudge', () => {
  // Medium tier. Bug caught: a lead blocked in wait_for_agents nudged for time it spent waiting, a
  // nudge sent twice in one run, a second run inheriting the first's clock (never nudged, or nudged
  // at once), or the nudge reported to the client as its own message or carried into a new run, or
  // delivered into the run with no nudge event for the live view.
  test('fires once per run after its active time, leaving out time spent waiting', async () => {
    await only({ runNudgeSeconds: 60 });
    const log = spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      jest.useFakeTimers();
      const first = await startRun();
      const nudge = hubMessages.RUN_NUDGE_MESSAGE;
      jest.advanceTimersByTime(30 * SECOND);
      first.fake.feed(toolUse('w1', 'mcp__hub__wait_for_agents'));
      await first.fake.idle();
      jest.advanceTimersByTime(600 * SECOND);
      first.fake.feed(toolResult('w1'));
      await first.fake.idle();
      jest.advanceTimersByTime(29 * SECOND);
      expect(texts(first.fake)).not.toContain(nudge);

      const pushed = first.fake.nextPrompt();
      jest.advanceTimersByTime(1 * SECOND);
      const sent = await pushed;
      expect(sent.message.content).toBe(nudge);
      expect(sent.priority).toBe('next');
      first.fake.feed(lifecycle(sent.uuid ?? ''));
      await first.fake.idle();
      jest.advanceTimersByTime(3600 * SECOND);
      await finish(first);
      expect(texts(first.fake).filter((text) => text === nudge)).toHaveLength(1);
      // the run's first message is reported as it starts; the nudge never is
      expect(
        first.events.filter((event) => event.type === 'messageDelivered').map((event) => event.id),
      ).toEqual([first.fake.prompts[0]?.uuid ?? '']);
      expect(first.events.filter((event) => event.type === 'nudge')).toEqual([
        {
          type: 'nudge',
          kind: 'run',
          text: hubMessages.RUN_NUDGE_TEXT,
          sessionId: first.sessionId,
        },
      ]);
      expect(first.events.at(-1)).toMatchObject({ type: 'turnEnd', undelivered: [] });

      // the next run of the same session starts its own clock
      const second = await startRun(first.sessionId);
      jest.advanceTimersByTime(59 * SECOND);
      expect(texts(second.fake)).not.toContain(nudge);
      const again = second.fake.nextPrompt();
      jest.advanceTimersByTime(1 * SECOND);
      expect((await again).message.content).toBe(nudge);
      await finish(second);
    } finally {
      log.mockRestore();
    }
  });
});

describe('the context size nudge', () => {
  // Medium tier. Bug caught: the nudge never sent because the context is read only at the end of
  // a run, sent below the threshold, sent at every step past it, or sent again at the first step of
  // every later run of a session that stays large (the Research Writer a lead kept resuming was told
  // to stop and reply with a checklist 8 times, and its closing reply was never the answer); and,
  // seen live, a lead that drifted past the threshold across many short runs reached 707k and 560k
  // tokens with no nudge because each run wanted 30k more than it started with.
  test('fires once per level: the setting, 500k, then every 100k, across runs and a legacy row', async () => {
    await only({ contextNudgeLevels: [1000, 500_000] });
    const log = spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const nudge = hubMessages.CONTEXT_NUDGE_MESSAGE;
      const later = laterNudge.LATER_CONTEXT_NUDGE_MESSAGE;
      // it asks for the hand_off fields in this order: state, remaining, traps
      const headings = ['1. state:', '2. remaining:', '3. traps:'];
      const headingPositions = headings.map((heading) => nudge.indexOf(heading));
      expect(headingPositions.every((position) => position > -1)).toBe(true);
      expect(headingPositions).toEqual(headingPositions.toSorted((left, right) => left - right));
      const { default: Session } = await import('../database/models/Session');
      const levelOf = async (sessionId: string) =>
        (await Session.findByPk(sessionId))?.contextNudgedLevel;
      const first = await startRun();
      // 300 + 300 + 100 + 10 output = 710, the run's start
      first.fake.feed(...step(300, 300, 100));
      await first.fake.idle();
      expect(texts(first.fake)).not.toContain(nudge);
      const pushed = first.fake.nextPrompt();
      // 500 + 300 + 190 + 10 = 1000, exactly the threshold
      first.fake.feed(...step(500, 300, 190));
      const sent = await pushed;
      expect(sent.message.content).toBe(nudge);
      // the session is marked once the model begins the nudge, not when it is pushed
      first.fake.feed(lifecycle(sent.uuid ?? ''));
      first.fake.feed(...step(900, 300, 200), ...step(1000, 300, 200));
      await first.fake.idle();
      await finish(first);
      expect(texts(first.fake).filter((text) => text === nudge)).toHaveLength(1);
      expect((await Session.findByPk(first.sessionId))?.contextNudgedAt).toBeInstanceOf(Date);
      expect(await levelOf(first.sessionId)).toBe(1000);

      // a later run over the first level from its first step is not asked again
      const second = await startRun(first.sessionId);
      second.fake.feed(...step(10, 1200, 0));
      await second.fake.idle();
      await db.sequelize.query('SELECT 1');
      expect(texts(second.fake)).toEqual(['hello']);
      const reached = second.fake.nextPrompt();
      second.fake.feed(...step(10, 499_990, 0));
      const secondLevel = await reached;
      expect(secondLevel.message.content).toBe(later);
      second.fake.feed(lifecycle(secondLevel.uuid ?? ''));
      second.fake.feed(...step(10, 520_000, 0));
      await second.fake.idle();
      await finish(second);
      expect(await levelOf(first.sessionId)).toBe(500_000);

      const third = await startRun(first.sessionId);
      third.fake.feed(...step(10, 560_000, 0));
      await third.fake.idle();
      await db.sequelize.query('SELECT 1');
      expect(texts(third.fake)).toEqual(['hello']);
      const reachedThird = third.fake.nextPrompt();
      third.fake.feed(...step(10, 600_000, 0));
      expect((await reachedThird).message.content).toBe(later);
      await finish(third);

      const legacy = crypto.randomUUID();
      await Session.create({ id: legacy, accountId, userId, contextNudgedAt: new Date() });
      const fourth = await startRun(legacy);
      const legacyPushed = fourth.fake.nextPrompt();
      fourth.fake.feed(...step(10, 560_000, 0));
      expect((await legacyPushed).message.content).toBe(later);
      await finish(fourth);

      const other = await startRun();
      const otherPushed = other.fake.nextPrompt();
      other.fake.feed(...step(10, 1200, 0));
      expect((await otherPushed).message.content).toBe(nudge);
      await finish(other);
    } finally {
      log.mockRestore();
    }
  });
});

describe('the context nudge at the end of a run', () => {
  // Medium tier. Bug caught (seen live: a worker's context nudge sat after its final answer, never
  // read): the nudge is pushed into the CLI at the first step over the threshold, which can be the
  // run's last. The run then ends before the CLI began the nudge (it is not in `pending`, so the
  // result settles the turn and the CLI is closed), yet the session was already marked nudged, so
  // no later run asks again: the agent is never told. Whatever the fix does (carry the nudge into the
  // drain, or leave the session unmarked), a session marked nudged must be one whose model began it.
  test('a session is marked nudged only when its model began the nudge', async () => {
    await only({ contextNudgeLevels: [1000, 500_000] });
    const log = spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const nudge = hubMessages.CONTEXT_NUDGE_MESSAGE;
      const first = await startRun();
      first.fake.feed(...step(100, 0, 0));
      await first.fake.idle();
      const pushed = first.fake.nextPrompt();
      first.fake.feed(...step(1200, 0, 0));
      expect((await pushed).message.content).toBe(nudge);
      // the final answer ends the run; the CLI never began the nudge
      first.fake.feed(result('completed'));
      const ended = await first.turn.done;
      expect(first.events.filter((event) => event.type === 'nudge')).toEqual([]);
      expect(ended.contextNudged).toBe(false);
      const { default: Session } = await import('../database/models/Session');
      const marked = (await Session.findByPk(first.sessionId))?.contextNudgedAt instanceof Date;
      expect(marked).toBe(ended.contextNudged);
    } finally {
      log.mockRestore();
    }
  });
});

// Runs one message of the session through turns.ts, as a dispatched session runs, lets `drive` play
// the fake CLI's side, ends the run, and answers with the run's result and the report its
// dispatcher is handed (sessions/reports.ts).
const runAndReport = async (
  sessionId: string,
  drive: (started: Started) => Promise<void>,
): Promise<{ ended: TurnResult; report: AgentReport }> => {
  const { deliver } = await import('../modules/sessions/turns');
  const { reportTo } = await import('../modules/sessions/reports');
  const reports: Array<AgentReport> = [];
  reportTo(sessionId, {
    wake: (report) => {
      reports.push(report);
    },
  });
  const events: Array<SessionEvent> = [];
  let turn: Turn | null = null;
  current = null;
  deliver(
    { sessionId, userId, agentId: 1 },
    'hello',
    (prompt) => {
      turn = run(prompt, { userId, id: sessionId }, options, {
        emit: (event) => events.push(event),
      });
      return turn;
    },
    false,
  );
  if (turn === null) throw new Error('no turn started');
  const started = await attach(turn, events, sessionId);
  await drive(started);
  started.fake.feed(result('completed'));
  const ended = await (turn as Turn).done;
  for (let i = 0; i < 50 && reports.length === 0; i += 1) await db.sequelize.query('SELECT 1');
  const [report] = reports;
  if (report === undefined) throw new Error('the session reported nothing');
  return { ended, report };
};

describe("the dispatcher's note on a large context", () => {
  // Medium tier. Bug caught: a dispatcher handed a checklist as if it were the answer to its task
  // with nothing to say the hub asked for it (it reported "stop messages I did not send"); a
  // session that stays large giving it no figure after its one nudge, so it keeps resuming a
  // session it should replace; the checklist claim made for a reply no nudge produced; or a note
  // on a session under the threshold, or with the setting off.
  test('gives the figure on every report at or over the threshold and names the checklist only when the nudge ran', async () => {
    await only({ contextNudgeLevels: [1000, 500_000] });
    const log = spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const { reportText } = await import('../modules/claude/tools/agentReportText');
      const sessionId = await ownedSession();

      // the run that crosses the threshold is nudged, begins the nudge, and replies with its checklist
      const first = await runAndReport(sessionId, async ({ fake }) => {
        fake.feed(...step(100, 0, 0));
        await fake.idle();
        const pushed = fake.nextPrompt();
        fake.feed(...step(1200, 0, 0));
        const sent = await pushed;
        fake.feed(lifecycle(sent.uuid ?? ''));
        await fake.idle();
      });
      const figure = `its context is ${first.ended.contextUsed?.toLocaleString('en-US')} of ${first.ended.contextMax.toLocaleString('en-US')} tokens`;
      const checklist = 'not necessarily the answer to your task';
      expect(first.report.context).toEqual({
        tokens: first.ended.contextUsed ?? 0,
        window: first.ended.contextMax,
        nudged: true,
      });
      expect(reportText(first.report)).toContain(`Hub note on session ${sessionId}: ${figure}`);
      expect(reportText(first.report)).toContain(checklist);
      // the wake-up message a dispatcher is sent carries the same note
      expect(hubMessages.wakeUpMessage(first.report)).toContain(checklist);

      // the next run starts over the threshold and is not nudged again: the figure stays, the
      // checklist claim goes
      const second = await runAndReport(sessionId, async ({ fake }) => {
        fake.feed(...step(10, 1500, 0));
        await fake.idle();
        await db.sequelize.query('SELECT 1');
        expect(texts(fake)).toEqual(['hello']);
      });
      expect(reportText(second.report)).toContain(
        `Hub note on session ${sessionId}: its context is ${second.ended.contextUsed?.toLocaleString('en-US')}`,
      );
      expect(reportText(second.report)).toContain('dispatch a fresh agent');
      expect(reportText(second.report)).not.toContain(checklist);

      // under the threshold: no note
      const small = await runAndReport(await ownedSession(), async ({ fake }) => {
        fake.feed(...step(10, 100, 0));
        await fake.idle();
      });
      expect(small.report.context).toBeNull();
      expect(reportText(small.report)).not.toContain('Hub note');

      // the setting off: no note, however large the context
      await only({ contextNudgeLevels: [] });
      const off = await runAndReport(sessionId, async ({ fake }) => {
        fake.feed(...step(10, 5000, 0));
        await fake.idle();
      });
      expect(off.report.context).toBeNull();
      expect(reportText(off.report)).not.toContain('Hub note');
    } finally {
      log.mockRestore();
    }
  });
});

describe('the stall watchdog', () => {
  // Medium tier. Bug caught: a hung run left running forever, stopped by a path other than the
  // cancel (so not wound down), stopped without a notice, or reported to its dispatcher as an
  // ordinary stop instead of a stall.
  test('stops a run that sends nothing, and its dispatcher is told it stalled', async () => {
    await only({ stallSeconds: 600 });
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { deliver } = await import('../modules/sessions/turns');
      const { reportTo } = await import('../modules/sessions/reports');
      const sessionId = await ownedSession();
      jest.useFakeTimers();
      const reports: Array<AgentReport> = [];
      reportTo(sessionId, {
        wake: (report) => {
          reports.push(report);
        },
      });
      const events: Array<SessionEvent> = [];
      let turn: Turn | null = null;
      current = null;
      deliver(
        { sessionId, userId, agentId: 1 },
        'hello',
        (prompt) => {
          turn = run(prompt, { userId, id: sessionId }, options, {
            emit: (event) => events.push(event),
          });
          return turn;
        },
        false,
      );
      if (turn === null) throw new Error('no turn started');
      const { fake } = await attach(turn, events, sessionId);
      jest.advanceTimersByTime(599 * SECOND);
      expect(fake.interrupts).toBe(0);
      expect((turn as Turn).cancelAsked?.()).toBe(false);
      jest.advanceTimersByTime(1 * SECOND);
      expect(fake.interrupts).toBe(1);
      expect((turn as Turn).cancelAsked?.()).toBe(true);
      const ended = await (turn as Turn).done;
      expect([ended.cancelled, ended.stalled]).toEqual([true, true]);
      expect(events.filter((event) => event.type === 'turnNotice')).toMatchObject([
        { kind: 'stalled', requestedModel: null, actualModel: null },
      ]);
      expect(events.at(-1)).toMatchObject({ type: 'turnEnd', cancelled: true });
      for (let i = 0; i < 50 && reports.length === 0; i += 1) await db.sequelize.query('SELECT 1');
      expect(reports).toMatchObject([
        { sessionId, ended: 'stalled', error: null, errorKind: 'stall' },
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  // Medium tier. Bug caught: a long Bash command, or a manager blocked in wait_for_agents, taken
  // for a hung run and stopped; or the clock not starting again once the call returns.
  test('leaves a run alone while a tool call is open, and counts again from its result', async () => {
    await only({ stallSeconds: 600 });
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      jest.useFakeTimers();
      const started = await startRun();
      const { fake } = started;
      fake.feed(toolUse('b1', 'Bash'));
      await fake.idle();
      jest.advanceTimersByTime(3600 * SECOND);
      fake.feed(toolResult('b1'), toolUse('w1', 'mcp__hub__wait_for_agents'));
      await fake.idle();
      jest.advanceTimersByTime(3600 * SECOND);
      expect(fake.interrupts).toBe(0);
      fake.feed(toolResult('w1'));
      await fake.idle();
      jest.advanceTimersByTime(600 * SECOND);
      expect(fake.interrupts).toBe(1);
      expect((await started.turn.done).stalled).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  test('Medium: a tool call cut off before it ran stays open until the next model call starts, then stops holding off the stall', async () => {
    await only({ stallSeconds: 600 });
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      jest.useFakeTimers();
      const started = await startRun();
      const { fake } = started;
      fake.feed({
        type: 'stream_event',
        parent_tool_use_id: null,
        event: {
          type: 'content_block_start',
          content_block: { type: 'tool_use', id: 'cut', name: 'Bash' },
        },
      });
      await fake.idle();
      jest.advanceTimersByTime(3600 * SECOND);
      expect(fake.interrupts).toBe(0);
      fake.feed(...step(10, 0, 0));
      await fake.idle();
      jest.advanceTimersByTime(599 * SECOND);
      expect(fake.interrupts).toBe(0);
      jest.advanceTimersByTime(1 * SECOND);
      expect(fake.interrupts).toBe(1);
      expect((await started.turn.done).stalled).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  // Medium tier. Bug caught: a stalled agent that ignores the interrupt (a frozen process) left
  // running, ended twice (an error and a turnEnd, or two errors), or reported to its dispatcher or
  // recorded in the runs table as a plain failure because the kill leaves no result.
  test('kills a stalled run that does not wind down, ends it once and calls it stalled', async () => {
    await only({ stallSeconds: 60 });
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { onTurnEnd } = await import('../modules/sessions/turns');
      const { deliver } = await import('../modules/sessions/turns');
      const { onRunChange } = await import('../modules/sessions/runLog');
      const { default: Run } = await import('../database/models/Run');
      const endings: Array<{ stalled: boolean; failure: RunFailure | null }> = [];
      const sessionId = await ownedSession();
      onTurnEnd((ended) => {
        if (ended.sessionId === sessionId) endings.push(ended);
      });
      // The run's row is closed in the background, after the turn's end. onRunChange is told once
      // each write has landed (the open, then the close), so this settles on the first change that
      // finds a closed row, with no polling.
      const closedRows = new Promise<Array<InstanceType<typeof Run>>>((resolve, reject) => {
        onRunChange((_user, changed) => {
          if (changed !== sessionId) return;
          Run.findAll({ where: { sessionId, endedAt: { [Op.ne]: null } } }).then((rows) => {
            if (rows.length > 0) resolve(rows);
          }, reject);
        });
      });
      ignoresInterrupt = true;
      jest.useFakeTimers();
      const events: Array<SessionEvent> = [];
      let turn: Turn | null = null;
      current = null;
      deliver(
        { sessionId, userId, agentId: 1 },
        'hello',
        (prompt) => {
          turn = run(prompt, { userId, id: sessionId }, options, {
            emit: (event) => events.push(event),
          });
          return turn;
        },
        false,
      );
      if (turn === null) throw new Error('no turn started');
      const { fake } = await attach(turn, events, sessionId);
      jest.advanceTimersByTime(60 * SECOND);
      expect(fake.interrupts).toBe(1);
      jest.advanceTimersByTime(10 * SECOND);
      await expect((turn as Turn).done).rejects.toThrow('The run stalled');
      expect(events.slice(-2).map((event) => event.type)).toEqual(['turnNotice', 'error']);
      expect(events.filter((event) => ['turnEnd', 'error'].includes(event.type))).toHaveLength(1);
      const closed = await closedRows;
      expect(endings).toMatchObject([{ stalled: true }]);
      expect(closed.map((row) => [row.outcome, row.error, row.errorKind])).toEqual([
        ['stalled', null, 'stall'],
      ]);
      // nothing left to fire once the run is over
      jest.advanceTimersByTime(3600 * SECOND);
      expect(fake.interrupts).toBe(1);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('a setting of 0', () => {
  // Medium tier. Bug caught: 0 read as "at once" instead of "off", nudging or stopping every run
  // the moment it starts.
  test('turns each feature off', async () => {
    await only({});
    jest.useFakeTimers();
    const started = await startRun();
    started.fake.feed(...step(900_000, 0, 0));
    await started.fake.idle();
    jest.advanceTimersByTime(86_400 * SECOND);
    expect(started.fake.interrupts).toBe(0);
    expect(started.fake.prompts).toHaveLength(1);
    await finish(started);
  });
});
