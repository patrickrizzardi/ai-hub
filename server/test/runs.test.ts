import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { Turn, TurnResult } from '../modules/claude/execute';
import { TurnError } from '../modules/claude/runError';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * The runs table's bookkeeping (modules/sessions/runLog.ts) as the hub's turns write it: the real
 * turns module, the real rows in a scratch database, and a stand-in for the agent runner whose turn
 * each test ends the way it names, through the same `done` and `cancel` a real turn has. How a real
 * turn's own paths (a result, the cancel held before the first message, the kill timer) settle
 * `done` is startTurn's and is tested with it (run-watch.test.ts, turn-notices.test.ts); every one
 * of them settles it in one of the shapes below.
 *
 * High tier (data integrity): a run left open, closed twice or closed with the wrong outcome reads
 * as a session running forever, or a failure as a success, on every view built on the table. One
 * table of the ways a run ends (ten cases), one test of the interrupt, which ends one run and
 * opens the next, and one of the start-up close: twelve in all, past the usual eight, because the
 * brief named each ending path and each one is a separate place the outcome and its kind are
 * decided. Four more for the tool-call capture each closed run sets off (usageStats/toolCapture.ts):
 * that it lands, that every run of a burst the start-up close ends is captured too, that captures
 * go four at a time in turn, and that one that fails leaves the run alone and names its session in
 * the log. Run with the compose stack up: see
 * harness.ts.
 */

let db: ScratchDatabase;
let turns: typeof import('../modules/sessions/turns');
let runLog: typeof import('../modules/sessions/runLog');
let Run: typeof import('../database/models/Run').default;
let Session: typeof import('../database/models/Session').default;
let userId: number;
let accountId: number;

beforeAll(async () => {
  db = await startScratchDatabase();
  const { default: User } = await import('../database/models/User');
  const { default: Account } = await import('../database/models/Account');
  const user = await User.create({ email: 'r@test.local', password: 'unused', name: 'R' });
  userId = user.id;
  accountId = (await Account.create({ userId, name: 'Claude', weeklyReset: new Date() })).id;
  ({ default: Run } = await import('../database/models/Run'));
  ({ default: Session } = await import('../database/models/Session'));
  turns = await import('../modules/sessions/turns');
  runLog = await import('../modules/sessions/runLog');
  (await import('../modules/usageStats/toolCapture')).startToolCallCapture();
});

afterAll(async () => {
  await db.stop();
});

const newSession = async (): Promise<string> => {
  const id = crypto.randomUUID();
  await Session.create({ id, accountId, userId });
  return id;
};

const result = (overrides: Partial<TurnResult> = {}): TurnResult => ({
  blocks: [],
  resultUuid: crypto.randomUUID(),
  isError: false,
  cancelled: false,
  terminalReason: null,
  turnUsd: 0,
  totalUsd: 0,
  tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  durationMs: 0,
  contextUsed: null,
  contextMax: 200_000,
  undelivered: [],
  systemPrompt: [],
  contextNudgeTokens: 0,
  contextNudged: false,
  stalled: false,
  failure: null,
  ...overrides,
});

// A turn the test ends: by resolving or rejecting `done`, or through cancel(), which ends it with
// what `onCancel` gives (a cancelled result, as a stop at the next tool boundary does).
interface Controlled {
  turn: Turn;
  end: (outcome: TurnResult | Error) => void;
}

const controlled = (onCancel: () => TurnResult = () => result({ cancelled: true })): Controlled => {
  const { promise, resolve, reject } = Promise.withResolvers<TurnResult>();
  const end = (outcome: TurnResult | Error): void => {
    if (outcome instanceof Error) reject(outcome);
    else resolve(outcome);
  };
  return {
    turn: {
      send: () => null,
      cancel: () => {
        end(onCancel());
      },
      done: promise,
    },
    end,
  };
};

// Starts a run of the session through turns.ts with this turn; the run id it was started with.
const startWith = (sessionId: string, turn: Turn): string => {
  let started = '';
  turns.deliver(
    { sessionId, userId, agentId: 1 },
    'hello',
    (_prompt, _resume, _carried, { runId }) => {
      started = runId;
      return turn;
    },
    true,
  );
  return started;
};

type RunRow = InstanceType<typeof Run>;

// The session's runs once `ready` holds for them, polling the database itself, never a timer.
const runsWhen = async (
  sessionId: string,
  ready: (rows: Array<RunRow>) => boolean,
): Promise<Array<RunRow>> => {
  for (let i = 0; i < 500; i += 1) {
    const rows = await Run.findAll({ where: { sessionId }, order: [['id', 'ASC']] });
    if (ready(rows)) return rows;
  }
  throw new Error('the runs never reached the expected state');
};

const allClosed =
  (count: number) =>
  (rows: Array<RunRow>): boolean =>
    rows.length === count && rows.every((row) => row.endedAt !== null);

const LONG = 'x'.repeat(40_000);

// a service start's failure with its log lines, longer than the 200 characters other kinds keep
const SERVICE_DETAIL = `MySQL 9.7 did not start: It was not healthy after 60 s, so the agent did not run. Its last log lines:\n${'[ERROR] InnoDB: cannot allocate memory\n'.repeat(20)}`;

describe('how a run ends', () => {
  // High tier. Bug caught: a way of ending that leaves the run open, writes a second row, or records
  // the wrong outcome, error, kind or reply: an error result taken for a finish, a stall for a plain
  // stop or failure, a non-hub error's internals stored as the error, a failure stored with no kind
  // (every failure reads "The run failed" again), a service's failure cut to the 200 characters
  // other kinds keep or stored under another kind, or a long reply stored whole.
  test.each([
    [
      'finished',
      (c: Controlled) => {
        c.end(result({ blocks: [{ kind: 'answer', text: 'all done' }] }));
      },
      {
        outcome: 'finished',
        error: null,
        errorKind: null,
        reply: 'all done',
        replyTruncated: false,
      },
    ],
    [
      'failed with an error result',
      (c: Controlled) => {
        c.end(
          result({
            isError: true,
            terminalReason: 'max_turns',
            failure: { kind: 'max_turns', detail: 'stopped after hitting the max turns limit' },
          }),
        );
      },
      {
        outcome: 'failed',
        error: 'stopped after hitting the max turns limit',
        errorKind: 'max_turns',
        reply: '',
        replyTruncated: false,
      },
    ],
    [
      'failed with a hub error',
      (c: Controlled) => {
        c.end(new TurnError('No such session', { kind: 'unknown' }));
      },
      {
        outcome: 'failed',
        error: 'No such session',
        errorKind: 'unknown',
        reply: '',
        replyTruncated: false,
      },
    ],
    [
      'failed with any other error',
      (c: Controlled) => {
        c.end(new Error('relation "secret" does not exist at /app/server/x.ts'));
      },
      {
        outcome: 'failed',
        error: 'the run failed on an unexpected error (Error)',
        errorKind: 'unknown',
        reply: '',
        replyTruncated: false,
      },
    ],
    [
      'failed with the agent process dying',
      (c: Controlled) => {
        c.end(
          Object.assign(new Error('exited. stderr: ENOENT /home/x/secret'), {
            errorClass: 'process_exited_nonzero',
            exitCode: 137,
          }),
        );
      },
      {
        outcome: 'failed',
        error: 'the agent process exited with code 137',
        errorKind: 'crash',
        reply: '',
        replyTruncated: false,
      },
    ],
    [
      'failed with a service that would not start',
      (c: Controlled) => {
        c.end(new TurnError(SERVICE_DETAIL, { kind: 'service' }));
      },
      {
        outcome: 'failed',
        error: SERVICE_DETAIL,
        errorKind: 'service',
        reply: '',
        replyTruncated: false,
      },
    ],
    [
      'stopped by a cancel',
      (c: Controlled) => {
        c.turn.cancel();
      },
      { outcome: 'stopped', error: null, errorKind: null, reply: '', replyTruncated: false },
    ],
    [
      'stalled and wound down',
      (c: Controlled) => {
        c.end(result({ cancelled: true, stalled: true }));
      },
      { outcome: 'stalled', error: null, errorKind: 'stall', reply: '', replyTruncated: false },
    ],
    [
      'stalled and killed',
      (c: Controlled) => {
        c.end(new TurnError('The run stalled', { kind: 'stall' }));
      },
      { outcome: 'stalled', error: null, errorKind: 'stall', reply: '', replyTruncated: false },
    ],
    [
      'finished with a reply over the limit',
      (c: Controlled) => {
        c.end(result({ blocks: [{ kind: 'answer', text: `${LONG}é` }] }));
      },
      {
        outcome: 'finished',
        error: null,
        errorKind: null,
        reply: LONG.slice(0, 32_000),
        replyTruncated: true,
      },
    ],
  ] as const)('%s', async (_case, endIt, expected) => {
    const sessionId = await newSession();
    const c = controlled();
    const runId = startWith(sessionId, c.turn);
    const [open] = await runsWhen(sessionId, (rows) => rows.length === 1);
    expect(open).toMatchObject({ runId, endedAt: null, outcome: null, reply: null });
    endIt(c);
    const [closed] = await runsWhen(sessionId, allClosed(1));
    expect(closed).toMatchObject({ runId, ...expected });
    expect((closed?.endedAt?.getTime() ?? 0) >= (closed?.startedAt.getTime() ?? 1)).toBe(true);
  });

  // High tier. Bug caught: an interrupt recorded as a plain stop, the stopped run and the next one
  // written as one row, or the next run never opened, so the session reads idle while it runs.
  test('an interrupt ends the running run and the next one is a new row', async () => {
    const sessionId = await newSession();
    const first = controlled();
    startWith(sessionId, first.turn);
    await runsWhen(sessionId, (rows) => rows.length === 1);
    const stopping = turns.stopTurn(sessionId);
    if (stopping === null) throw new Error('no run to stop');
    await stopping;
    const second = controlled();
    let secondRunId = '';
    turns.startAfterStop(
      { sessionId, userId, agentId: 1 },
      'again',
      (_prompt, _resume, _carried, { runId }) => {
        secondRunId = runId;
        return second.turn;
      },
      [],
    );
    const both = await runsWhen(
      sessionId,
      (rows) => rows.length === 2 && rows[0]?.endedAt !== null,
    );
    expect(both.map((row) => [row.outcome, row.endedAt === null])).toEqual([
      ['interrupted', false],
      [null, true],
    ]);
    expect(both[1]?.runId).toBe(secondRunId);
    second.end(result());
    expect((await runsWhen(sessionId, allClosed(2))).map((row) => row.outcome)).toEqual([
      'interrupted',
      'finished',
    ]);
  });
});

describe('a close that fails', () => {
  // High tier (data integrity). Bug caught (card #1407): a run whose close write failed was
  // forgotten with endedAt null, so its session read idle beside an open row until the next restart
  // closed it as failed, and its tool calls were captured only then.
  test('is tried again until the row is closed, and the run is announced closed once', async () => {
    const sessionId = await newSession();
    const c = controlled();
    const runId = startWith(sessionId, c.turn);
    await runsWhen(sessionId, (rows) => rows.length === 1);
    const announced = new Promise<void>((resolve) => {
      runLog.onRunClosed((run) => {
        if (run.sessionId === sessionId) resolve();
      });
    });
    const logged = spyOn(console, 'error').mockImplementation(() => undefined);
    const closeWrite = spyOn(Run, 'update').mockRejectedValueOnce(new Error('database went away'));
    try {
      c.end(result({ blocks: [{ kind: 'answer', text: 'done' }] }));
      await announced;
      const [closed] = await runsWhen(sessionId, allClosed(1));
      expect(closed).toMatchObject({ runId, outcome: 'finished', reply: 'done' });
      expect(closeWrite).toHaveBeenCalledTimes(2);
      expect(runLog.hasUnclosedRun(sessionId)).toBe(false);
    } finally {
      closeWrite.mockRestore();
      logged.mockRestore();
    }
  });
});

describe('the start-up close', () => {
  // High tier. Bug caught: a run a restart cut off left open (the session reads running forever),
  // closed with no reason, or a closed run rewritten with the restart's outcome.
  test('closes every open run as failed and leaves closed ones alone', async () => {
    const sessionId = await newSession();
    const endedAt = new Date('2026-10-01T10:00:00Z');
    const done = await Run.create({
      runId: crypto.randomUUID(),
      sessionId,
      userId,
      startedAt: new Date('2026-10-01T09:00:00Z'),
      endedAt,
      outcome: 'stopped',
      reply: 'partial',
    });
    const cutOff = await Run.create({
      runId: crypto.randomUUID(),
      sessionId,
      userId,
      startedAt: new Date('2026-10-01T11:00:00Z'),
    });
    const before = Date.now();
    expect(await runLog.reconcileRuns()).toBe(1);
    await done.reload();
    await cutOff.reload();
    expect(done).toMatchObject({ endedAt, outcome: 'stopped', error: null, reply: 'partial' });
    expect(cutOff).toMatchObject({
      outcome: 'failed',
      error: 'The hub restarted while this run was going.',
      errorKind: 'restart',
      reply: '',
      replyTruncated: false,
    });
    expect(cutOff.endedAt?.getTime() ?? 0).toBeGreaterThanOrEqual(before);
    expect(await runLog.reconcileRuns()).toBe(0);
  });
});

describe('the tool-call capture', () => {
  const sql = async (query: string, bind: Array<unknown> = []): Promise<Array<unknown>> => {
    const { sequelize } = await import('../database/models');
    const [rows] = await sequelize.query(query, { bind });
    return rows;
  };

  // A call and its result in the session's transcript, stored as the SDK mirrors them, now.
  const storeCall = async (sessionId: string, id: string): Promise<void> => {
    const { sessionStore } = await import('../modules/claude/sessionStore');
    const now = Date.now();
    await sessionStore.append({ projectKey: 'unused', sessionId }, [
      {
        type: 'assistant',
        uuid: crypto.randomUUID(),
        timestamp: new Date(now).toISOString(),
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'bun test' } }],
        },
      },
      {
        type: 'user',
        uuid: crypto.randomUUID(),
        timestamp: new Date(now + 1).toISOString(),
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }],
        },
      },
    ]);
  };

  // Settles when the session's next run is announced closed. The capture's own listener was
  // registered first (beforeAll), so by then its capture has started.
  const nextClose = (sessionId: string): Promise<void> =>
    new Promise((resolve) => {
      runLog.onRunClosed((run) => {
        if (run.sessionId === sessionId) resolve();
      });
    });

  // The session's captured calls once every capture started so far has settled.
  const capturedCalls = async (sessionId: string): Promise<Array<unknown>> => {
    const { runCapturesSettled } = await import('../modules/usageStats/toolCapture');
    await runCapturesSettled();
    return sql(
      `SELECT "toolUseId", "runId" FROM "toolCalls" WHERE "sessionId" = $1 ORDER BY "id"`,
      [sessionId],
    );
  };

  // High tier (data integrity). Bug caught: a run's calls never written when it ends (the Tools
  // tab reads nothing for every new run), or written with no run or another run.
  test("a run's calls are written once its row is closed", async () => {
    const sessionId = await newSession();
    const c = controlled();
    const runId = startWith(sessionId, c.turn);
    await runsWhen(sessionId, (rows) => rows.length === 1);
    await storeCall(sessionId, 'call-1');
    const closed = nextClose(sessionId);
    c.end(result());
    await closed;
    expect(await capturedCalls(sessionId)).toEqual([{ toolUseId: 'call-1', runId }]);
  });

  // High tier (data integrity). Bug caught: a run the hub's restart cut off closed at start-up
  // without its calls captured, so the Tools tab never reads the work it did before the restart; or,
  // with more runs closed at once than captures may run, the ones queued behind the first four
  // never started (a slot not handed on).
  test('every run of a burst the restart closes has its calls captured', async () => {
    const runs = await Promise.all(
      Array.from({ length: 6 }, async (_, index) => {
        const sessionId = await newSession();
        const runId = crypto.randomUUID();
        await Run.create({ runId, sessionId, userId, startedAt: new Date(Date.now() - 1000) });
        await storeCall(sessionId, `burst-${index}`);
        return { sessionId, runId, index };
      }),
    );
    await runLog.reconcileRuns();
    for (const { sessionId, runId, index } of runs) {
      expect(await capturedCalls(sessionId)).toEqual([{ toolUseId: `burst-${index}`, runId }]);
    }
  });

  // High tier. Bug caught: a restart's closed runs all captured at once, crowding the
  // shared pool the boot queries need; or a queued capture jumping its turn or never run.
  test('captures go four at a time, in the order their runs closed', async () => {
    const { CAPTURES_AT_ONCE, inCaptureSlot } = await import('../modules/usageStats/toolCapture');
    let running = 0;
    let peak = 0;
    const started: Array<number> = [];
    const release: Array<() => void> = [];
    const all = Array.from({ length: 10 }, async (_, index) =>
      inCaptureSlot(async () => {
        running += 1;
        peak = Math.max(peak, running);
        started.push(index);
        await new Promise<void>((resolve) => {
          release[index] = resolve;
        });
        running -= 1;
        return index;
      }),
    );
    for (let next = 0; next < 10; next += 1) {
      // a job queued behind a slot starts a few microtasks after the slot is handed on
      for (let tick = 0; release[next] === undefined && tick < 100; tick += 1) {
        await Promise.resolve();
      }
      release[next]?.();
    }
    expect(await Promise.all(all)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect([CAPTURES_AT_ONCE, peak, started]).toEqual([4, 4, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]]);
  });

  // High tier. Bug caught: a capture that fails (here its table is missing) failing the run,
  // leaving it open, or throwing out of the run's end.
  test('a capture that fails leaves the run closed as it ended', async () => {
    const sessionId = await newSession();
    const c = controlled();
    startWith(sessionId, c.turn);
    await runsWhen(sessionId, (rows) => rows.length === 1);
    await storeCall(sessionId, 'call-2');
    const logged = spyOn(console, 'error').mockImplementation(() => undefined);
    await sql('ALTER TABLE "toolCalls" RENAME TO "toolCallsAway"');
    try {
      const announced = nextClose(sessionId);
      c.end(result({ blocks: [{ kind: 'answer', text: 'done' }] }));
      await announced;
      const [closed] = await runsWhen(sessionId, allClosed(1));
      expect(closed).toMatchObject({ outcome: 'finished', error: null, reply: 'done' });
      const { runCapturesSettled } = await import('../modules/usageStats/toolCapture');
      await runCapturesSettled();
      expect(
        logged.mock.calls.some((call) =>
          String(call[0]).includes(`Session ${sessionId}: capturing the tool calls`),
        ),
      ).toBe(true);
    } finally {
      await sql('ALTER TABLE "toolCallsAway" RENAME TO "toolCalls"');
      logged.mockRestore();
    }
  });

  // High tier (state handling). Bug caught: a settle listener that throws becoming an unhandled
  // rejection (a hub that can go down on it, the error dropped), or ending the other listeners.
  test('a settle listener that throws is logged and the other listeners still run', async () => {
    const sessionId = await newSession();
    const settledSessions: Array<string> = [];
    const unhandled: Array<unknown> = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    const failure = new Error('settle listener failed on purpose');
    turns.onSettled((settled) => {
      if (settled === sessionId) throw failure;
    });
    turns.onSettled((settled) => {
      settledSessions.push(settled);
    });
    const logged = spyOn(console, 'error').mockImplementation(() => undefined);
    process.on('unhandledRejection', onUnhandled);
    try {
      const c = controlled();
      startWith(sessionId, c.turn);
      await runsWhen(sessionId, (rows) => rows.length === 1);
      c.end(result());
      await runsWhen(sessionId, allClosed(1));
      for (let i = 0; i < 500 && !settledSessions.includes(sessionId); i += 1) {
        await Promise.allSettled(turns.stopTurnsInFlight());
        await Bun.sleep(0);
      }
      await Promise.allSettled(turns.stopTurnsInFlight());
      expect(settledSessions).toContain(sessionId);
      expect(logged.mock.calls.some((call) => call[1] === failure)).toBe(true);
      await Bun.sleep(0);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      logged.mockRestore();
    }
  });
});
