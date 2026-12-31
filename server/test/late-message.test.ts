import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test';
import * as sdk from '@anthropic-ai/claude-agent-sdk';
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { RunOptions, startTurn, Turn, TurnResult } from '../modules/claude/execute';
import type { StartTurn } from '../modules/sessions/turns';
import type { SessionEvent } from '../../shared/validation/SessionEvent';
import { startScratchDatabase, TEST_CLAUDE_TOKEN } from './harness';
import type { ScratchDatabase } from './harness';
import { until } from './polling';

/*
 * A hub message (the wake-up a lead gets when a worker reports) sent into a lead's running turn in
 * the turn's last moments: where does it end up? The real startTurn, turns.ts (deliver) and
 * reports.ts, with the real session and usage rows in a scratch database; only the SDK's `startup` is
 * replaced by a CLI the test scripts frame by frame. The CLI's behaviour for a late message is the
 * one a real CLI 2.1.312 showed against a fake Messages API (queued while the final answer streams,
 * `result`, then `started` and its own turn, also with stdin closed at the result): see the commit
 * message of this file.
 *
 * Medium tier (a turn's delivery of a hub message). Four tests where a Medium-tier unit gets about
 * three: the brief asked for each outcome separately (run in the drain, carried to a new turn,
 * sent just after the turn settled, sent while the result is being recorded) and each fails a
 * different line of readStream/turns.ts.
 */

let db: ScratchDatabase;
let run: typeof startTurn;
let userId: number;
let accountId: number;

type Frame = Record<string, unknown>;
type Script = (prompt: AsyncIterator<SDKUserMessage>) => AsyncGenerator<Frame, void>;
// One script per CLI the hub spawns for a session, in spawn order. The queue is the session's own,
// so a CLI the hub spawns by mistake for one test's session can never take another test's script.
const scripts = new Map<string, Array<Script>>();
const scriptsOf = ({ sessionId }: { sessionId: string }): Array<Script> => {
  const queue = scripts.get(sessionId) ?? [];
  scripts.set(sessionId, queue);
  return queue;
};

beforeAll(async () => {
  db = await startScratchDatabase();
  const { default: User } = await import('../database/models/User');
  const { createAccount } = await import('../modules/secrets/accounts');
  const user = await User.create({ email: 'late@test.local', password: 'unused', name: 'L' });
  userId = user.id;
  accountId = (await createAccount(userId, { name: 'Claude', token: TEST_CLAUDE_TOKEN })).id;
  await mock.module('@anthropic-ai/claude-agent-sdk', () => ({
    ...sdk,
    startup: async (startupArgs: Parameters<typeof sdk.startup>[0]) => ({
      close: () => undefined,
      query: (prompt: AsyncIterable<SDKUserMessage>) => {
        const options = startupArgs?.options;
        const sessionId = options?.resume ?? options?.sessionId ?? '';
        const script = scripts.get(sessionId)?.shift();
        if (script === undefined) {
          throw new Error(`the hub spawned a CLI for session ${sessionId} the test did not script`);
        }
        return Object.assign(script(prompt[Symbol.asyncIterator]()), {
          close: () => undefined,
          interrupt: async () => Promise.resolve(),
        });
      },
    }),
  }));
  ({ startTurn: run } = await import('../modules/claude/execute'));
});

afterAll(async () => {
  await db.stop();
});

const options: RunOptions = {
  model: 'haiku',
  effort: 'low',
  cwd: '/workspaces/unused',
  title: 'late',
  tools: [],
  systemPrompt: '',
  context: [],
};

const modelUsage = {
  'claude-haiku-5-5': {
    inputTokens: 10,
    outputTokens: 5,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    webSearchRequests: 0,
    costUSD: 0.001,
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
  },
};

const init: Frame = { type: 'system', subtype: 'init', model: 'claude-haiku-5-5' };

const lifecycle = (uuid: string, state: string): Frame => ({
  type: 'command_lifecycle',
  command_uuid: uuid,
  state,
});

const result = (usage: Record<string, unknown> = modelUsage): Frame => ({
  type: 'result',
  subtype: 'success',
  is_error: false,
  terminal_reason: 'completed',
  stop_reason: 'end_turn',
  result: '',
  duration_ms: 1,
  duration_api_ms: 1,
  num_turns: 1,
  total_cost_usd: 0.001,
  usage: {},
  modelUsage: usage,
  permission_denials: [],
  uuid: crypto.randomUUID(),
  session_id: 'unused',
});

// An answer block streamed as the API streams it.
const answer = (text: string): Array<Frame> => {
  const streamEvent = (event: Frame): Frame => ({
    type: 'stream_event',
    parent_tool_use_id: null,
    uuid: crypto.randomUUID(),
    session_id: 'unused',
    event,
  });
  return [
    streamEvent({
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' },
    }),
    streamEvent({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }),
    streamEvent({ type: 'content_block_stop', index: 0 }),
  ];
};

// The assistant message the CLI sends once it has the whole answer; the drain's frames are all the
// hub sees of a late turn (readStream does not stream them).
const assistantText = (text: string): Frame => ({
  type: 'assistant',
  parent_tool_use_id: null,
  uuid: crypto.randomUUID(),
  session_id: 'unused',
  message: { role: 'assistant', content: [{ type: 'text', text }] },
});

// The session as the hub keeps it, with the turns it started and what each emitted.
interface Seat {
  sessionId: string;
  events: Array<SessionEvent>;
  turns: Array<Turn>;
  ended: Array<unknown>;
  prompts: Array<unknown>;
  start: StartTurn;
}

const seat = async (): Promise<Seat> => {
  const { default: Session } = await import('../database/models/Session');
  const { id: sessionId } = await Session.create({ id: crypto.randomUUID(), accountId, userId });
  const made: Seat = {
    sessionId,
    events: [],
    turns: [],
    ended: [],
    prompts: [],
    start: (prompt, resume, carried, { runId, openingId }) => {
      made.prompts.push(prompt);
      const turn = run(prompt, { userId, id: sessionId, resume }, options, {
        emit: (event) => made.events.push(event),
        carried,
        runId,
        openingId,
      });
      const index = made.turns.push(turn) - 1;
      turn.done.then(
        (ended) => {
          made.ended[index] = ended.cancelled ? 'cancelled' : (ended.failure ?? 'finished');
        },
        (error: unknown) => {
          made.ended[index] = `rejected: ${String(error)}`;
        },
      );
      return turn;
    },
  };
  return made;
};

const owned = (sessionId: string, from: string | null = null) => ({
  sessionId,
  userId,
  agentId: 1,
  from,
});

const LIVENESS_LIMIT_MS = 30_000;
const awaitCondition = (condition: () => boolean, evidence?: () => unknown): Promise<void> =>
  until(condition, {
    timeoutMs: LIVENESS_LIMIT_MS,
    intervalMs: 2,
    evidence: () => evidence?.() ?? 'no state captured',
  });

const deliveredIds = (events: Array<SessionEvent>): Array<string> =>
  events.flatMap((event) => (event.type === 'messageDelivered' ? [event.id] : []));

const answers = (events: Array<SessionEvent>): Array<string> =>
  events.flatMap((event) => (event.type === 'answer' ? [event.text] : []));

const WAKE = 'WAKE-UP: the worker reported';

describe('a hub message sent into a turn in its last moments', () => {
  // Bug asked about (Medium tier): the lead's wake-up arrives as it writes its final answer. The
  // CLI runs it as its own turn after the result (the drain). Observed: delivered once, no second
  // turn, but the model's reply to it is NOT streamed (readStream skips the drain's frames); the
  // owner's page gets it from the transcript re-read at turnEnd.
  test('runs in the drain: delivered once with no new turn, its reply not streamed live', async () => {
    const lead = await seat();
    const worker = await seat();
    const { reportTo } = await import('../modules/sessions/reports');
    const { wakeUpMessage } = await import('../modules/sessions/hubMessage');
    const { deliver } = await import('../modules/sessions/turns');
    reportTo(worker.sessionId, {
      to: lead.sessionId,
      wake: (report) => {
        deliver(owned(lead.sessionId, worker.sessionId), wakeUpMessage(report), lead.start, true);
      },
    });
    let wakeId = '';
    scriptsOf(lead).push(async function* (prompt) {
      const first = await prompt.next();
      yield init;
      yield lifecycle(first.value.uuid ?? '', 'started');
      yield* answer('final answer to Chief');
      // the worker finishes now, while the lead's turn is ending
      deliver(owned(worker.sessionId), 'do the job', worker.start, false);
      const wake = await prompt.next();
      wakeId = wake.value.uuid ?? '';
      yield lifecycle(wakeId, 'queued');
      yield result();
      yield lifecycle(wakeId, 'started');
      yield* answer('reply to the report');
      yield result();
      for (let next = await prompt.next(); next.done !== true; next = await prompt.next()) {
        // the hub ended the CLI's input after the first result
      }
    });
    scriptsOf(worker).push(async function* (prompt) {
      const first = await prompt.next();
      yield init;
      yield lifecycle(first.value.uuid ?? '', 'started');
      yield result();
    });
    deliver(owned(lead.sessionId), 'hello', lead.start, false);
    await awaitCondition(() => lead.turns.length === 1);
    const ended: TurnResult = await (lead.turns[0] as Turn).done;
    expect(lead.turns).toHaveLength(1);
    expect(ended.undelivered).toEqual([]);
    expect(wakeId).not.toBe('');
    expect(deliveredIds(lead.events)).toContain(wakeId);
    expect(
      lead.events.find((event) => event.type === 'messageDelivered' && event.id === wakeId),
    ).toMatchObject({ startsTurn: true });
    expect(answers(lead.events)).toEqual(['final answer to Chief']);
    expect(lead.events.at(-1)).toMatchObject({ type: 'turnEnd', undelivered: [] });
    await (worker.turns[0] as Turn).done;
  });

  // Bug asked about (Medium tier): the CLI never starts the late message (it exits with its input
  // closed). It must not be marked given and forgotten: readStream lists it undelivered and turns.ts
  // starts a new turn with it.
  test('never started by the CLI: carried into a new turn', async () => {
    const lead = await seat();
    const { deliver } = await import('../modules/sessions/turns');
    scriptsOf(lead).push(
      async function* (prompt) {
        const first = await prompt.next();
        yield init;
        yield lifecycle(first.value.uuid ?? '', 'started');
        yield* answer('final answer to Chief');
        deliver(owned(lead.sessionId), WAKE, lead.start, true);
        const wake = await prompt.next();
        yield lifecycle(wake.value.uuid ?? '', 'queued');
        yield result();
        for (let next = await prompt.next(); next.done !== true; next = await prompt.next()) {
          // the CLI ends with its input without starting the message
        }
      },
      async function* (prompt) {
        const first = await prompt.next();
        yield init;
        yield lifecycle(first.value.uuid ?? '', 'started');
        yield result();
      },
    );
    deliver(owned(lead.sessionId), 'hello', lead.start, false);
    await awaitCondition(() => lead.turns.length === 2);
    expect(lead.prompts[1]).toBe(WAKE);
    const second: TurnResult = await (lead.turns[1] as Turn).done;
    expect(second.undelivered).toEqual([]);
  });

  // Medium tier. Bug caught (seen live): a message the owner sent into a running turn waits in the
  // chat as "queued" under the id the hub told the page. The CLI never started it, so the next turn
  // carried it, but that turn reported its first message delivered under a fresh id: the page never
  // matched it, and the message showed twice, delivered and still queued.
  test('never started by the CLI: its new turn reports it delivered under the id the sender was told', async () => {
    const lead = await seat();
    const { deliver } = await import('../modules/sessions/turns');
    const told: Array<string> = [];
    scriptsOf(lead).push(
      async function* (prompt) {
        const first = await prompt.next();
        yield init;
        yield lifecycle(first.value.uuid ?? '', 'started');
        yield* answer('final answer to Chief');
        deliver(
          { ...owned(lead.sessionId), onSent: (id) => told.push(id) },
          WAKE,
          lead.start,
          true,
        );
        const wake = await prompt.next();
        yield lifecycle(wake.value.uuid ?? '', 'queued');
        yield result();
        for (let next = await prompt.next(); next.done !== true; next = await prompt.next()) {
          // the CLI ends with its input without starting the message
        }
      },
      async function* (prompt) {
        const first = await prompt.next();
        yield init;
        yield lifecycle(first.value.uuid ?? '', 'started');
        yield result();
      },
    );
    deliver(owned(lead.sessionId), 'hello', lead.start, false);
    await awaitCondition(() => lead.turns.length === 2);
    await (lead.turns[1] as Turn).done;
    expect(told).toHaveLength(1);
    expect(deliveredIds(lead.events)).toContain(told[0] ?? '');
  });

  // Bug asked about (Medium tier): the message is sent a moment after readStream settled the turn
  // (control finished, pending taken), before the turn's done resolves. send() must answer null so
  // turns.ts starts a turn for it, instead of pushing it into a CLI that is about to be closed.
  test('sent just after the turn settled: a new turn starts with it', async () => {
    const lead = await seat();
    const { deliver } = await import('../modules/sessions/turns');
    scriptsOf(lead).push(
      async function* (prompt) {
        const first = await prompt.next();
        yield init;
        yield lifecycle(first.value.uuid ?? '', 'started');
        try {
          yield result();
        } finally {
          // runs when readStream breaks out of the loop, right after it settled the turn
          deliver(owned(lead.sessionId), WAKE, lead.start, true);
        }
      },
      async function* (prompt) {
        const first = await prompt.next();
        yield init;
        yield lifecycle(first.value.uuid ?? '', 'started');
        yield result();
      },
    );
    deliver(owned(lead.sessionId), 'hello', lead.start, false);
    await awaitCondition(() => lead.turns.length === 2);
    expect(lead.prompts[1]).toBe(WAKE);
    expect(((await (lead.turns[0] as Turn).done) as TurnResult).undelivered).toEqual([]);
    await (lead.turns[1] as Turn).done;
  });

  // Bug asked about (Medium tier): the message is sent while the hub records the result's usage
  // (an await between reading the result and deciding whether anything is pending). The CLI is idle
  // by then and starts the message at once, so the turn must go on as a drain, not settle.
  test('sent while the hub records the result: the drain delivers it', async () => {
    const lead = await seat();
    const { deliver } = await import('../modules/sessions/turns');
    let wakeId = '';
    scriptsOf(lead).push(async function* (prompt) {
      const first = await prompt.next();
      yield init;
      yield lifecycle(first.value.uuid ?? '', 'started');
      yield result();
      const wake = await prompt.next();
      wakeId = wake.value.uuid ?? '';
      yield lifecycle(wakeId, 'queued');
      yield lifecycle(wakeId, 'started');
      yield result();
      for (let next = await prompt.next(); next.done !== true; next = await prompt.next()) {
        // the hub ended the CLI's input
      }
    });
    // the hub's write of the result's usage rows is held until the message is sent: it lands inside
    // the write every time, whatever the database's speed
    const { default: Usage } = await import('../database/models/Usage');
    const hookName = `late-message-${lead.sessionId}`;
    let sentDuringWrite = false;
    Usage.addHook('beforeBulkCreate', hookName, (rows) => {
      if (sentDuringWrite || rows[0]?.get('sessionId') !== lead.sessionId) return;
      sentDuringWrite = true;
      deliver(owned(lead.sessionId), WAKE, lead.start, true);
    });
    try {
      deliver(owned(lead.sessionId), 'hello', lead.start, false);
      await awaitCondition(() => lead.turns.length === 1);
      const ended: TurnResult = await (lead.turns[0] as Turn).done;
      expect(sentDuringWrite).toBe(true);
      expect(lead.turns).toHaveLength(1);
      expect(ended.undelivered).toEqual([]);
      expect(deliveredIds(lead.events)).toContain(wakeId);
    } finally {
      Usage.removeHook('beforeBulkCreate', hookName);
    }
  });

  // Medium tier. Bug caught (seen live): a worker finished task A and wrote its reply; the
  // follow-up for task B reached it as that turn ended, so the session ran again before it settled
  // and its dispatcher got ONE report, carrying only task B's reply. reportOf (reports.ts) reads the
  // last run alone, so every earlier run's reply of the same stretch of work is dropped.
  test('two runs before one settle: the dispatcher is given the reply of each', async () => {
    const worker = await seat();
    const { reportTo } = await import('../modules/sessions/reports');
    const { reportText } = await import('../modules/claude/tools/agentReportText');
    const { deliver } = await import('../modules/sessions/turns');
    const reported: Array<string> = [];
    reportTo(worker.sessionId, {
      wake: (report) => {
        reported.push(reportText(report));
      },
    });
    const stateOfRuns = (): unknown => ({
      runsStarted: worker.turns.length,
      runsEnded: worker.ended,
      scriptsNotSpawned: scriptsOf(worker).length,
      reportsReceived: reported,
    });
    scriptsOf(worker).push(
      async function* (prompt) {
        const first = await prompt.next();
        yield init;
        yield lifecycle(first.value.uuid ?? '', 'started');
        yield* answer('REPORT-A task A is done');
        // the follow-up for task B arrives as the turn ends, and the CLI never starts it
        deliver(owned(worker.sessionId), 'task B please', worker.start, true);
        const followUp = await prompt.next();
        yield lifecycle(followUp.value.uuid ?? '', 'queued');
        yield result();
        for (let next = await prompt.next(); next.done !== true; next = await prompt.next()) {
          // the CLI ends with its input without starting the message
        }
      },
      async function* (prompt) {
        const first = await prompt.next();
        yield init;
        yield lifecycle(first.value.uuid ?? '', 'started');
        yield* answer('REPORT-B task B is done');
        yield result();
      },
    );
    deliver(owned(worker.sessionId), 'task A please', worker.start, false);
    await awaitCondition(() => reported.length > 0, stateOfRuns);
    try {
      expect(worker.turns).toHaveLength(2);
      expect(reported).toHaveLength(1);
      expect(reported[0]).toContain('REPORT-B task B is done');
      expect(reported[0]).toContain('REPORT-A task A is done');
    } catch (error) {
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}\nstate: ${JSON.stringify(stateOfRuns())}`,
        { cause: error },
      );
    }
  });

  // Medium tier. Bug caught: a follow-up the CLI answers in the drain (after the turn's result) never
  // reaches the dispatcher: the report's reply is built from the streamed blocks, and the drain's
  // frames are not streamed, so the report carried only the first answer.
  test('a follow-up answered in the drain reaches the dispatcher with the first answer', async () => {
    const worker = await seat();
    const { reportTo } = await import('../modules/sessions/reports');
    const { reportText } = await import('../modules/claude/tools/agentReportText');
    const { deliver } = await import('../modules/sessions/turns');
    const reported: Array<string> = [];
    reportTo(worker.sessionId, {
      wake: (report) => {
        reported.push(reportText(report));
      },
    });
    scriptsOf(worker).push(async function* (prompt) {
      const first = await prompt.next();
      yield init;
      yield lifecycle(first.value.uuid ?? '', 'started');
      yield* answer('REPORT-A task A is done');
      yield assistantText('REPORT-A task A is done');
      deliver(owned(worker.sessionId), 'task B please', worker.start, true);
      const followUp = await prompt.next();
      yield lifecycle(followUp.value.uuid ?? '', 'queued');
      yield result();
      yield lifecycle(followUp.value.uuid ?? '', 'started');
      yield assistantText('REPORT-B task B is done');
      yield result();
      for (let next = await prompt.next(); next.done !== true; next = await prompt.next()) {
        // the hub ended the CLI's input after the first result
      }
    });
    deliver(owned(worker.sessionId), 'task A please', worker.start, false);
    await awaitCondition(() => reported.length > 0);
    expect(worker.turns).toHaveLength(1);
    expect(reported).toHaveLength(1);
    expect(reported[0]).toContain('REPORT-A task A is done');
    expect(reported[0]).toContain('REPORT-B task B is done');
  });

  // Medium tier. Bug caught: a single run's reply changed by the several-replies format.
  test('one run with no drain reads as its closing reply alone', async () => {
    const worker = await seat();
    const { reportTo } = await import('../modules/sessions/reports');
    const { reportText } = await import('../modules/claude/tools/agentReportText');
    const { deliver } = await import('../modules/sessions/turns');
    const reported: Array<string> = [];
    reportTo(worker.sessionId, {
      wake: (report) => {
        reported.push(reportText(report));
      },
    });
    scriptsOf(worker).push(async function* (prompt) {
      const first = await prompt.next();
      yield init;
      yield lifecycle(first.value.uuid ?? '', 'started');
      yield* answer('ONLY reply');
      yield result();
    });
    deliver(owned(worker.sessionId), 'task please', worker.start, false);
    await awaitCondition(() => reported.length > 0);
    expect(reported[0]).toContain('Its closing reply:\nONLY reply');
    expect(reported[0]).not.toContain('Reply 1 of');
  });

  // Medium tier. Bug caught (Fail Fast): wakeDispatcher dropped the dispatcher entry and told the
  // owner's page the report was delivered before the send into the lead was known to work, and a
  // rejected send was only logged, so the lead's wait_for_agents then said "already reached you"
  // for a result it never got. A rejected wake leaves the report owed: the entry stays, and the
  // lead's next wait takes it.
  test('a wake whose send rejects leaves the report owed to the next wait', async () => {
    const worker = await seat();
    const lead = await seat();
    const { reportTo, dispatcherOf, hasOwedReport } = await import('../modules/sessions/reports');
    const { runWait } = await import('../modules/sessions/waitRun');
    const { deliver } = await import('../modules/sessions/turns');
    let failures = 0;
    const dispatcher = {
      to: lead.sessionId,
      wake: async (): Promise<void> => {
        failures += 1;
        throw new Error('the lead could not be reached');
      },
    };
    reportTo(worker.sessionId, dispatcher);
    scriptsOf(worker).push(async function* (prompt) {
      const first = await prompt.next();
      yield init;
      yield lifecycle(first.value.uuid ?? '', 'started');
      yield* answer('REPORT-A task A is done');
      yield result();
    });
    deliver(owned(worker.sessionId), 'task A please', worker.start, false);
    await awaitCondition(() => failures > 0);
    await awaitCondition(() => dispatcherOf(worker.sessionId) !== undefined);
    expect(dispatcherOf(worker.sessionId)).toBe(dispatcher);
    expect(hasOwedReport(worker.sessionId)).toBe(true);
    const [entry] = await runWait(
      { userId, sessionId: lead.sessionId },
      {
        ids: [worker.sessionId],
        observed: new Set(),
        until: 'all',
        signal: undefined,
        waitMs: 1000,
      },
    );
    expect(entry).toMatchObject({ sessionId: worker.sessionId, state: 'finished' });
    expect(JSON.stringify(entry)).toContain('REPORT-A task A is done');
    // given once
    const [again] = await runWait(
      { userId, sessionId: lead.sessionId },
      {
        ids: [worker.sessionId],
        observed: new Set(),
        until: 'all',
        signal: undefined,
        waitMs: 1000,
      },
    );
    expect(again).toMatchObject({ state: 'idle' });
  });

  // High tier (data a lead is owed). Bug caught (Card #1688): a report sent to the session's parent
  // because no dispatcher was bound was marked given when its send failed, so the lead's wait said
  // it had already reached it. A rejected send to the parent leaves the report owed to the lead's
  // next wait, which takes it once.
  test('a report whose send to the parent failed stays fetchable by the lead', async () => {
    const worker = await seat();
    const lead = await seat();
    const { receiverDispatcher, parentReceiverOf } = await import('../modules/sessions/handover');
    const { setParentDispatcher, hasOwedReport } = await import('../modules/sessions/reports');
    const { runWait } = await import('../modules/sessions/waitRun');
    const { deliver } = await import('../modules/sessions/turns');
    const noSuchLead = receiverDispatcher(userId, crypto.randomUUID());
    await expect(
      noSuchLead.wake({
        sessionId: worker.sessionId,
        ended: 'finished',
        error: null,
        errorKind: null,
        interruptions: 0,
        reply: 'done',
        runMs: 0,
        tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        backBrief: false,
        context: null,
      }),
    ).rejects.toThrow();
    try {
      let failures = 0;
      setParentDispatcher(async (sessionId) =>
        sessionId === worker.sessionId
          ? {
              to: lead.sessionId,
              wake: async (): Promise<void> => {
                failures += 1;
                throw new Error('the lead could not be reached');
              },
            }
          : null,
      );
      scriptsOf(worker).push(async function* (prompt) {
        const first = await prompt.next();
        yield init;
        yield lifecycle(first.value.uuid ?? '', 'started');
        yield* answer('REPORT-P the parent task is done');
        yield result();
      });
      deliver(owned(worker.sessionId), 'task P please', worker.start, false);
      await awaitCondition(() => failures > 0);
      await awaitCondition(() => hasOwedReport(worker.sessionId));
      const waitOnWorker = async () =>
        runWait(
          { userId, sessionId: lead.sessionId },
          {
            ids: [worker.sessionId],
            observed: new Set(),
            until: 'all',
            signal: undefined,
            waitMs: 1000,
          },
        );
      const [entry] = await waitOnWorker();
      expect(entry).toMatchObject({ sessionId: worker.sessionId, state: 'finished' });
      expect(JSON.stringify(entry)).toContain('REPORT-P the parent task is done');
      const [again] = await waitOnWorker();
      expect(again).toMatchObject({ state: 'idle' });
    } finally {
      setParentDispatcher(parentReceiverOf);
    }
  });

  // High tier (data a lead is owed). Bug caught (Card #1688, lead handed off): which session a
  // report owed to a handed-off lead goes to was read from process memory (reports.ts liveEndOf),
  // which a restart empties, so the report of a worker no dispatcher was bound to went to the
  // retired lead. The stored hand-off (replacedBySessionId) names the successor, however many
  // hand-offs the lead went through.
  test('a report with no dispatcher bound goes to the live end of a handed-off lead', async () => {
    const { default: Session } = await import('../database/models/Session');
    const { parentReceiverOf } = await import('../modules/sessions/handover');
    const lead = await seat();
    const successor = await seat();
    const last = await seat();
    await Session.update(
      { retired: true, replacedBySessionId: successor.sessionId },
      { where: { id: lead.sessionId } },
    );
    await Session.update(
      { retired: true, replacedBySessionId: last.sessionId },
      { where: { id: successor.sessionId } },
    );
    const { id: workerId } = await Session.create({
      id: crypto.randomUUID(),
      accountId,
      userId,
      parentSessionId: lead.sessionId,
    });
    expect((await parentReceiverOf(workerId))?.to).toBe(last.sessionId);
  });

  // Medium tier. Bug caught: an owed report outlived the settle that superseded it. The lead's wait
  // took the newer report, and its next wait on the idle worker was given the older one again.
  test('an owed report is dropped when a later settle gives its report to a wait', async () => {
    const worker = await seat();
    const lead = await seat();
    const { reportTo, hasOwedReport } = await import('../modules/sessions/reports');
    const { runWait } = await import('../modules/sessions/waitRun');
    const { deliver } = await import('../modules/sessions/turns');
    let failures = 0;
    reportTo(worker.sessionId, {
      to: lead.sessionId,
      wake: async (): Promise<void> => {
        failures += 1;
        throw new Error('the lead could not be reached');
      },
    });
    const scriptReply = (text: string): void => {
      scriptsOf(worker).push(async function* (prompt) {
        const first = await prompt.next();
        yield init;
        yield lifecycle(first.value.uuid ?? '', 'started');
        yield* answer(text);
        yield result();
      });
    };
    const wait = async () =>
      runWait(
        { userId, sessionId: lead.sessionId },
        {
          ids: [worker.sessionId],
          observed: new Set(),
          until: 'all',
          signal: undefined,
          waitMs: 1000,
        },
      );
    scriptReply('REPORT-A task A is done');
    deliver(owned(worker.sessionId), 'task A please', worker.start, false);
    await awaitCondition(() => failures > 0);
    await awaitCondition(() => hasOwedReport(worker.sessionId));
    scriptReply('REPORT-B task B is done');
    deliver(owned(worker.sessionId), 'task B please', worker.start, false);
    const [taken] = await wait();
    expect(JSON.stringify(taken)).toContain('REPORT-B task B is done');
    expect(hasOwedReport(worker.sessionId)).toBe(false);
    const [again] = await wait();
    expect(again).toMatchObject({ state: 'idle' });
  });
});

describe('a late result whose usage is not recorded at first', () => {
  const lateTurn = (lead: Seat, lateResult: Frame): void => {
    scriptsOf(lead).push(async function* (prompt) {
      const first = await prompt.next();
      yield init;
      yield lifecycle(first.value.uuid ?? '', 'started');
      yield* answer('final answer');
      yield result();
      const late = await prompt.next();
      const lateId = late.value.uuid ?? '';
      yield lifecycle(lateId, 'queued');
      yield lifecycle(lateId, 'started');
      yield* answer('reply to the late message');
      yield lateResult;
      for (let next = await prompt.next(); next.done !== true; next = await prompt.next()) {
        // the hub ended the CLI's input
      }
    });
  };

  // Runs the lead's turn with a hub message sent while the first result's usage is written, so the
  // CLI answers it in the drain; `onDrainWrite` runs inside the drain result's usage write.
  const runWithLateMessage = async (
    lead: Seat,
    onDrainWrite: (writes: number) => void,
  ): Promise<TurnResult> => {
    const { deliver } = await import('../modules/sessions/turns');
    const { default: Usage } = await import('../database/models/Usage');
    const hookName = `late-usage-${lead.sessionId}`;
    let writes = 0;
    Usage.addHook('beforeBulkCreate', hookName, (rows) => {
      if (rows[0]?.get('sessionId') !== lead.sessionId) return;
      writes += 1;
      if (writes === 1) deliver(owned(lead.sessionId), WAKE, lead.start, true);
      else onDrainWrite(writes);
    });
    try {
      deliver(owned(lead.sessionId), 'hello', lead.start, false);
      await awaitCondition(() => lead.turns.length === 1);
      return await (lead.turns[0] as Turn).done;
    } finally {
      Usage.removeHook('beforeBulkCreate', hookName);
    }
  };

  const usageRows = async (sessionId: string): Promise<number> => {
    const { default: Usage } = await import('../database/models/Usage');
    return Usage.count({ where: { sessionId } });
  };

  // Bug (Medium tier: usage drives the spend figures): readStream logged a failed record() of the
  // drain's result and went on, so its tokens and cost went missing with only a console line. The
  // failing record here is reportedTotals refusing a model id that names no family, which no retry
  // can cure.
  test('a result no retry can record ends the turn normally, with a notice naming it', async () => {
    const lead = await seat();
    const lateResult = result({ 'claude-mystery-9': modelUsage['claude-haiku-5-5'] });
    lateTurn(lead, lateResult);
    const ended = await runWithLateMessage(lead, () => undefined);
    expect(ended.isError).toBe(false);
    expect(ended.resultUuid).toBe(lateResult['uuid'] as string);
    expect(lead.events.at(-1)).toMatchObject({ type: 'turnEnd', isError: false });
    expect(lead.events.filter((event) => event.type === 'turnNotice')).toMatchObject([
      { kind: 'usageUnrecorded', message: expect.stringContaining(lateResult['uuid'] as string) },
    ]);
    expect(await usageRows(lead.sessionId)).toBe(1);
  });

  // Bug (Medium tier): a database blip on the drain's usage write losing the late turn's spend.
  test('a failed write is retried and lands once, with no notice', async () => {
    const lead = await seat();
    lateTurn(lead, result());
    const { ConnectionError } = await import('sequelize');
    const ended = await runWithLateMessage(lead, (writes) => {
      if (writes === 2) throw new ConnectionError(new Error('the database blipped'));
    });
    expect(ended.isError).toBe(false);
    expect(lead.events.some((event) => event.type === 'turnNotice')).toBe(false);
    expect(await usageRows(lead.sessionId)).toBe(2);
  });
});

describe('a first result whose usage is not recorded at first', () => {
  const firstResultTurn = (lead: Seat): void => {
    scriptsOf(lead).push(async function* (prompt) {
      const first = await prompt.next();
      yield init;
      yield lifecycle(first.value.uuid ?? '', 'started');
      yield* answer('the good reply');
      yield result();
      for (let next = await prompt.next(); next.done !== true; next = await prompt.next()) {
        // the hub ended the CLI's input
      }
    });
  };

  // Runs a one-result turn with the usage write failing on the writes `failsOnWrite` names.
  const runWithFailingWrites = async (
    lead: Seat,
    failsOnWrite: (writes: number) => boolean,
  ): Promise<TurnResult> => {
    const { deliver } = await import('../modules/sessions/turns');
    const { default: Usage } = await import('../database/models/Usage');
    const { ConnectionError } = await import('sequelize');
    const hookName = `first-usage-${lead.sessionId}`;
    let writes = 0;
    Usage.addHook('beforeBulkCreate', hookName, (rows) => {
      if (rows[0]?.get('sessionId') !== lead.sessionId) return;
      writes += 1;
      if (failsOnWrite(writes)) throw new ConnectionError(new Error('the database blipped'));
    });
    try {
      deliver(owned(lead.sessionId), 'hello', lead.start, false);
      await awaitCondition(() => lead.turns.length === 1);
      return await (lead.turns[0] as Turn).done;
    } finally {
      Usage.removeHook('beforeBulkCreate', hookName);
    }
  };

  const usageRows = async (sessionId: string): Promise<number> => {
    const { default: Usage } = await import('../database/models/Usage');
    return Usage.count({ where: { sessionId } });
  };

  // Bug (Medium tier: a database blip lost a good reply): the turn's first result was recorded with
  // no retry, so one failed usage write threw out of readStream and failed the whole turn.
  test('a failed write of the first result is retried and lands once, with no notice', async () => {
    const lead = await seat();
    firstResultTurn(lead);
    const ended = await runWithFailingWrites(lead, (writes) => writes === 1);
    expect(ended.isError).toBe(false);
    expect(answers(lead.events)).toEqual(['the good reply']);
    expect(lead.events.at(-1)).toMatchObject({ type: 'turnEnd', isError: false });
    expect(lead.events.some((event) => event.type === 'turnNotice')).toBe(false);
    expect(await usageRows(lead.sessionId)).toBe(1);
  });

  test('a first result no retry can record ends the turn normally, with a notice naming it', async () => {
    const lead = await seat();
    firstResultTurn(lead);
    const ended = await runWithFailingWrites(lead, () => true);
    expect(ended.isError).toBe(false);
    expect(answers(lead.events)).toEqual(['the good reply']);
    expect(lead.events.at(-1)).toMatchObject({ type: 'turnEnd', isError: false });
    expect(lead.events.filter((event) => event.type === 'turnNotice')).toMatchObject([
      { kind: 'usageUnrecorded', message: expect.stringContaining(ended.resultUuid) },
    ]);
    expect(await usageRows(lead.sessionId)).toBe(0);
  });
});
