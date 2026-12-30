import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Turn, TurnResult } from '../modules/claude/execute';
import type { StartTurn } from '../modules/sessions/turns';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * The owner's Stop all, Pause all and Resume all (modules/sessions/pauseAll.ts) over the real turns
 * module and a scratch database, with a stand-in for the agent runner. High tier (it decides whether
 * an agent may run): Stop all interrupts the running turn, Pause all ends it at its tool call's end,
 * nothing starts while either stands, everything for a session is held in order, and Resume all hands
 * it over once, leaving a session an agent holds held. Run with the compose stack up: see harness.ts.
 */

let db: ScratchDatabase;
let turns: typeof import('../modules/sessions/turns');
let pauseAllModule: typeof import('../modules/sessions/pauseAll');
let pauseModule: typeof import('../modules/sessions/pause');
let Session: typeof import('../database/models/Session').default;
let until: typeof import('./turnStub').until;
let userId: number;
let otherUserId: number;
let accountId: number;
let otherAccountId: number;

beforeAll(async () => {
  db = await startScratchDatabase();
  const { default: User } = await import('../database/models/User');
  const { default: Account } = await import('../database/models/Account');
  userId = (await User.create({ email: 'pa@test.local', password: 'unused', name: 'P' })).id;
  otherUserId = (await User.create({ email: 'pb@test.local', password: 'unused', name: 'Q' })).id;
  accountId = (await Account.create({ userId, name: 'Claude', weeklyReset: new Date() })).id;
  otherAccountId = (
    await Account.create({ userId: otherUserId, name: 'Claude', weeklyReset: new Date() })
  ).id;
  ({ default: Session } = await import('../database/models/Session'));
  turns = await import('../modules/sessions/turns');
  pauseAllModule = await import('../modules/sessions/pauseAll');
  pauseModule = await import('../modules/sessions/pause');
  ({ until } = await import('./turnStub'));
});

// Waits on the state a boundary action leaves, which it reaches on a later tick: never a timer.
const becomes = (condition: () => boolean): Promise<true> =>
  until(() => (condition() ? true : undefined));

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

// A turn that ends cancelled, with `undelivered` left, when it is cancelled; the sent texts record
// what was folded into it.
const fakeTurn = (undelivered: TurnResult['undelivered'] = []): Turn => {
  const { promise, resolve } = Promise.withResolvers<TurnResult>();
  return {
    send: () => null,
    cancel: () => {
      resolve(result({ cancelled: true, undelivered }));
    },
    done: promise,
  };
};

// A starter that records the first message of each turn it starts, and starts `make()`'s turn.
const recorder = (
  make: () => Turn = () => fakeTurn(),
): { start: StartTurn; prompts: Array<unknown> } => {
  const prompts: Array<unknown> = [];
  return {
    prompts,
    start: (prompt) => {
      prompts.push(prompt);
      return make();
    },
  };
};

// The state a hub restart leaves: the stored hold, which covers every session. `storedKind` is the
// verb stored with it; null is a hold stored before the verb was, which reads Stop.
const restoreHoldOfEverySession = async (
  storedKind: 'pause' | 'stop' | null = null,
): Promise<void> => {
  const { sequelize } = await import('../database/models');
  await sequelize.query(
    `UPDATE "users" SET "allPausedAt" = now(), "allPausedKind" = :storedKind WHERE "id" = :userId`,
    { replacements: { userId, storedKind } },
  );
  await pauseAllModule.restoreAllPauses();
};

const storedKindOf = async (): Promise<unknown> => {
  const { sequelize } = await import('../database/models');
  const [row] = (await sequelize.query(`SELECT "allPausedKind" FROM "users" WHERE "id" = :userId`, {
    replacements: { userId },
    type: 'SELECT',
  })) as Array<{ allPausedKind: unknown }>;
  return row?.allPausedKind;
};

const deliverTo = (sessionId: string, text: string, start: StartTurn, owner = userId): void => {
  turns.deliver({ sessionId, userId: owner, agentId: 1 }, text, start, true);
};

describe('Stop all and Pause all', () => {
  // Bug caught: a run left going after Stop all (the agent runs two more turns), a message that
  // starts a run while paused, a resume that starts several runs or drops a message or its order.
  test('Stop all interrupts the running turn, holds everything in order, and Resume all starts one run', async () => {
    const sessionId = await newSession();
    const run = recorder(() => fakeTurn([{ id: crypto.randomUUID(), text: 'left over' }]));
    deliverTo(sessionId, 'first', run.start);
    const state = await pauseAllModule.stopAll(userId);
    expect(state).toMatchObject({ allPaused: true, kind: 'stop', toStop: 1, running: 0, held: 1 });
    // the Sessions page's row: held by the pause, one message waiting, its step was cut
    expect(state.sessions).toEqual([{ sessionId, stopping: false, waiting: 1, cut: true }]);
    expect(turns.runningTurn(sessionId)).toBeUndefined();
    deliverTo(sessionId, 'second', run.start);
    deliverTo(sessionId, 'third', run.start);
    expect(run.prompts).toHaveLength(1);
    expect(turns.heldCount(sessionId)).toBe(3);
    const resumed = await pauseAllModule.resumeAll(userId);
    expect(resumed).toMatchObject({
      allPaused: false,
      pausedAt: null,
      toStop: 0,
      held: 0,
      sessions: [],
    });
    expect(run.prompts).toHaveLength(2);
    const blocks = run.prompts[1] as Array<string>;
    expect(blocks.length).toBe(5);
    expect(blocks[0]).toContain('The owner stopped you');
    expect(blocks.slice(1)).toEqual([
      'left over',
      expect.stringContaining('Carry on from where you stopped'),
      'second',
      'third',
    ]);
  });

  // Bug caught: a message sent while the pause is still stopping the run (the turn is still open,
  // so it is held) landing ahead of what the stopped run left, and of the note, so the agent reads
  // the later message first.
  test('a message sent while the run is being stopped is held after what the run left', async () => {
    const sessionId = await newSession();
    const run = recorder(() => fakeTurn([{ id: crypto.randomUUID(), text: 'left over' }]));
    deliverTo(sessionId, 'first', run.start);
    // the first push of the pause comes while the run is still open, before it is interrupted
    const { setRowUpdatePublisher } = await import('../modules/library/rowUpdated');
    let sent = false;
    setRowUpdatePublisher((pushUser, message) => {
      if (sent || pushUser !== userId || message.type !== 'rowUpdated') return;
      if (message.kind !== 'pauseAll') return;
      sent = true;
      deliverTo(sessionId, 'sent while stopping', run.start);
    });
    await pauseAllModule.stopAll(userId);
    setRowUpdatePublisher(() => undefined);
    expect(sent).toBe(true);
    await pauseAllModule.resumeAll(userId);
    const blocks = run.prompts[1] as Array<string>;
    expect(blocks[0]).toContain('The owner stopped you');
    expect(blocks.slice(1)).toEqual([
      'left over',
      expect.stringContaining('Carry on from where you stopped'),
      'sent while stopping',
    ]);
  });

  // Bug caught: the bar's count only arriving with the final answer, so "Pausing… N of M stopped"
  // could not rise live: every step of the pause must be pushed, first with nothing stopped yet.
  test('pushes the state when the pause begins and as each run ends', async () => {
    const { default: User } = await import('../database/models/User');
    const { default: Account } = await import('../database/models/Account');
    const ownUserId = (await User.create({ email: 'pc@test.local', password: 'unused', name: 'R' }))
      .id;
    const ownAccountId = (
      await Account.create({ userId: ownUserId, name: 'Claude', weeklyReset: new Date() })
    ).id;
    const ownSession = async (): Promise<string> => {
      const id = crypto.randomUUID();
      await Session.create({ id, accountId: ownAccountId, userId: ownUserId });
      return id;
    };
    const { setRowUpdatePublisher } = await import('../modules/library/rowUpdated');
    const pushed: Array<{
      toStop: number;
      running: number;
      stoppingIds: Array<string>;
    }> = [];
    setRowUpdatePublisher((pushUser, message) => {
      if (pushUser === ownUserId && message.type === 'rowUpdated' && message.kind === 'pauseAll') {
        pushed.push({
          toStop: message.row.toStop,
          running: message.row.running,
          stoppingIds: message.row.sessions
            .filter((entry) => entry.stopping)
            .map((entry) => entry.sessionId),
        });
      }
    });
    const first = await ownSession();
    const second = await ownSession();
    const run = recorder();
    deliverTo(first, 'one', run.start, ownUserId);
    deliverTo(second, 'two', run.start, ownUserId);
    await pauseAllModule.stopAll(ownUserId);
    setRowUpdatePublisher(() => undefined);
    await pauseAllModule.resumeAll(ownUserId);
    // both runs were open when the pause began, each a row reading "Stopping" until it has ended
    expect(pushed[0]?.stoppingIds).toEqual(expect.arrayContaining([first, second]));
    expect(pushed[0]).toMatchObject({ toStop: 2, running: 2 });
    expect(pushed.at(-1)).toMatchObject({ toStop: 2, running: 0, stoppingIds: [] });
    expect(pushed.every((state) => state.toStop === 2)).toBe(true);
  });

  // Bug caught: a session made while the restored hold stands starting its first run; a held queue
  // left behind by Resume all. A hold restored after a restart covers every session (Stop all and
  // Pause all cover only the running ones, below). Medium tier.
  test('a session reached for the first time under a restored hold is held, and Resume all starts it', async () => {
    await restoreHoldOfEverySession();
    expect(await pauseAllModule.findPauseAll(userId)).toMatchObject({ kind: 'stop' });
    const sessionId = await newSession();
    const run = recorder();
    deliverTo(sessionId, 'hello', run.start);
    expect(run.prompts).toHaveLength(0);
    expect(turns.heldCount(sessionId)).toBe(1);
    await pauseAllModule.resumeAll(userId);
    expect(run.prompts).toEqual(['hello']);
    expect(turns.heldCount(sessionId)).toBe(0);
  });

  // Bug caught (#2948): a Pause all in force at a hub restart coming back as a Stop all, because
  // nothing stored which verb set the hold. High tier (it decides what the owner sees held and why).
  for (const verb of ['pause', 'stop'] as const) {
    test(`a ${verb} all in force at a restart comes back as a ${verb} all`, async () => {
      if (verb === 'pause') await pauseAllModule.pauseAll(userId);
      else await pauseAllModule.stopAll(userId);
      const storedKind = await storedKindOf();
      expect(storedKind).toBe(verb);
      await pauseAllModule.resumeAll(userId);
      expect(await storedKindOf()).toBeNull();
      await restoreHoldOfEverySession(verb);
      expect(await pauseAllModule.findPauseAll(userId)).toMatchObject({
        allPaused: true,
        kind: verb,
      });
      await pauseAllModule.resumeAll(userId);
    });
  }

  // Bug caught: an agent's resume_agent during Pause all releasing a session the owner-wide hold
  // still covers; and (Chief, 2026-12-24) Resume all leaving a session an agent holds frozen.
  test('Resume all releases a session an agent holds, and resume_agent releases nothing under Pause all', async () => {
    const own = await newSession();
    const other = await newSession();
    const run = recorder();
    await pauseModule.pauseSession(userId, own, { by: 'agent', agentId: 1 });
    await restoreHoldOfEverySession();
    deliverTo(own, 'for own', run.start);
    deliverTo(other, 'for other', run.start);
    // an agent's resume under the owner-wide pause
    expect(await pauseModule.resumeSession(userId, other, 'agent')).toMatchObject({ count: 0 });
    expect(run.prompts).toHaveLength(0);
    await pauseAllModule.resumeAll(userId);
    expect(run.prompts).toEqual(['for own', 'for other']);
    expect(turns.isPaused(own)).toBe(false);
    expect(turns.heldCount(own)).toBe(0);
  });

  // High: a sub-agent its lead held with pause_agent (cascade root, setter and stop mark stored) stays
  // frozen after Resume all, or is released with its stored markers left behind, or with its held
  // messages delivered twice or out of order. Authorization: the owner releases any hold.
  test('High: Resume all releases a lead-held sub-agent, clears its hold, and delivers its held messages once, in order', async () => {
    const lead = await newSession();
    const worker = await newSession();
    const run = recorder();
    await pauseModule.pauseSession(userId, lead, { by: 'agent', agentId: 1 }, { stopped: true });
    await pauseModule.pauseSession(
      userId,
      worker,
      { by: 'agent', agentId: 1 },
      { root: lead, stopped: true },
    );
    await pauseAllModule.pauseAll(userId);
    deliverTo(worker, 'first', run.start);
    deliverTo(worker, 'second', run.start);
    deliverTo(worker, 'third', run.start);
    expect(turns.heldCount(worker)).toBe(3);
    await pauseAllModule.resumeAll(userId);
    expect(run.prompts).toEqual([['first', 'second', 'third']]);
    expect(turns.isPaused(worker)).toBe(false);
    expect(turns.isPaused(lead)).toBe(false);
    expect(turns.heldCount(worker)).toBe(0);
    for (const id of [lead, worker]) {
      expect((await Session.findByPk(id))?.get()).toMatchObject({
        paused: false,
        ownerHold: false,
        agentHold: false,
        pausedBy: null,
        pausedByAgentId: null,
        holdStopped: false,
      });
    }
    await pauseAllModule.resumeAll(userId);
    expect(run.prompts).toHaveLength(1);
  });

  // Bug caught: Resume all leaving the owner's own per-agent hold in place, so the agent stays held
  // after the owner pressed Resume all; or releasing it while the owner-wide hold still stood.
  test("Resume all releases the owner's own per-agent hold too", async () => {
    const own = await newSession();
    const run = recorder();
    await pauseModule.pauseSession(userId, own, { by: 'owner' });
    deliverTo(own, 'for own', run.start);
    // a lead's resume does not start a session the owner holds
    expect(await pauseModule.resumeSession(userId, own, 'agent')).toMatchObject({
      wasPaused: false,
      stillHeldByOwner: true,
    });
    expect(run.prompts).toHaveLength(0);
    await pauseAllModule.resumeAll(userId);
    expect(run.prompts).toEqual(['for own']);
    expect(turns.isPaused(own)).toBe(false);
  });

  // Bug caught (Chief, 2026-12-16: "i pasued all and the hub told me all was paused but ... an
  // engineer CLEARLY still working"; High tier, it decides whether an agent may run): Pause all
  // covered only the sessions with a run open when it was pressed, so a message to an idle session
  // started a run under the hold. Every session is held; an idle one is listed only once a message
  // waits for it (not "Held by Pause all" with nothing in it, Chief's earlier report).
  test('High: Pause all holds an idle session too; its message waits and runs on Resume all', async () => {
    const running = await newSession();
    const idle = await newSession();
    const run = recorder(() => fakeTurn([{ id: crypto.randomUUID(), text: 'left over' }]));
    deliverTo(running, 'first', run.start);
    const toolCalls = await import('../modules/sessions/toolCalls');
    toolCalls.noteToolUse(running, {
      id: 'call-2',
      name: 'Bash',
      label: 'sleep',
      startedAt: new Date().toISOString(),
    });
    const state = await pauseAllModule.pauseAll(userId);
    expect(state.sessions.map((entry) => entry.sessionId)).toContain(running);
    expect(state.sessions.map((entry) => entry.sessionId)).not.toContain(idle);
    const idleRun = recorder();
    deliverTo(idle, 'hello idle', idleRun.start);
    expect(idleRun.prompts).toEqual([]);
    expect(turns.runningTurn(idle)).toBeUndefined();
    expect(turns.heldCount(idle)).toBe(1);
    toolCalls.noteToolResult(running, 'call-2');
    await becomes(() => turns.runningTurn(running) === undefined);
    const ended = await pauseAllModule.findPauseAll(userId);
    expect(ended.sessions).toContainEqual({
      sessionId: running,
      stopping: false,
      waiting: 1,
      cut: false,
    });
    expect(ended.sessions).toContainEqual({
      sessionId: idle,
      stopping: false,
      waiting: 1,
      cut: false,
    });
    const second = await pauseAllModule.pauseAll(userId);
    expect(second.toStop).toBe(ended.toStop);
    expect(second.running).toBe(ended.running);
    await pauseAllModule.resumeAll(userId);
    expect(run.prompts).toHaveLength(2);
    expect(idleRun.prompts).toEqual(['hello idle']);
    expect(turns.heldCount(idle)).toBe(0);
  });

  // Bug caught (same report; High tier): Stop all left an idle session free to start a run.
  test('High: Stop all holds an idle session too; its message waits and runs on Resume all', async () => {
    const running = await newSession();
    const idle = await newSession();
    const run = recorder(() => fakeTurn([{ id: crypto.randomUUID(), text: 'left over' }]));
    deliverTo(running, 'first', run.start);
    const state = await pauseAllModule.stopAll(userId);
    expect(state).toMatchObject({ allPaused: true, kind: 'stop', running: 0 });
    expect(state.sessions).toContainEqual({
      sessionId: running,
      stopping: false,
      waiting: 1,
      cut: true,
    });
    expect(state.sessions.map((entry) => entry.sessionId)).not.toContain(idle);
    expect(turns.runningTurn(running)).toBeUndefined();
    const idleRun = recorder();
    deliverTo(idle, 'hello idle', idleRun.start);
    expect(idleRun.prompts).toEqual([]);
    expect(turns.heldCount(idle)).toBe(1);
    const second = await pauseAllModule.stopAll(userId);
    expect(second.toStop).toBe(state.toStop);
    expect(second.sessions.map((entry) => entry.sessionId)).toEqual(
      expect.arrayContaining([running, idle]),
    );
    const paused = await pauseAllModule.pauseAll(userId);
    expect(paused.kind).toBe('stop');
    await pauseAllModule.resumeAll(userId);
    expect(run.prompts).toHaveLength(2);
    expect(idleRun.prompts).toEqual(['hello idle']);
    expect(turns.heldCount(idle)).toBe(0);
  });

  // Bug caught: Pause all cutting a running tool call short, or never holding the run it let finish.
  test('Pause all lets the running tool call finish, then ends the run held, nothing cut', async () => {
    const sessionId = await newSession();
    const run = recorder(() => fakeTurn([{ id: crypto.randomUUID(), text: 'left over' }]));
    deliverTo(sessionId, 'first', run.start);
    const toolCalls = await import('../modules/sessions/toolCalls');
    toolCalls.noteToolUse(sessionId, {
      id: 'call-1',
      name: 'Bash',
      label: 'sleep',
      startedAt: new Date().toISOString(),
    });
    // earlier tests leave runs open: they are armed too, and none is cut
    const open = turns.runningCount(userId);
    const state = await pauseAllModule.pauseAll(userId);
    // armed, not cut: the turn still runs and the state says Pause
    expect(state).toMatchObject({ allPaused: true, kind: 'pause', running: open });
    expect(turns.runningTurn(sessionId)).toBeDefined();
    toolCalls.noteToolResult(sessionId, 'call-1');
    await becomes(() => turns.runningTurn(sessionId) === undefined);
    expect(turns.runningTurn(sessionId)).toBeUndefined();
    await pauseAllModule.resumeAll(userId);
    const blocks = run.prompts[1] as Array<string>;
    expect(blocks[0]).toContain('The owner paused you');
    expect(blocks).toContain('left over');
  });

  // Bug caught (#698 item 3, a bug that shipped; Medium tier): a Pause all that cuts a worker's run
  // sent its lead an "interrupted before it finished" report, then a second report when the worker
  // finished after Resume all. The lead gets one report, when the worker finishes, counting the cut.
  test('Pause all of a worker owes its dispatcher one report, when the worker finishes', async () => {
    const reports = await import('../modules/sessions/reports');
    const toolCalls = await import('../modules/sessions/toolCalls');
    const sessionId = await newSession();
    const reported: Array<{ ended: string; interruptions: number }> = [];
    const { promise: firstReport, resolve: reportArrived } = Promise.withResolvers<void>();
    reports.reportTo(sessionId, {
      wake: (report) => {
        reported.push({ ended: report.ended, interruptions: report.interruptions });
        reportArrived();
      },
    });
    const { promise: finishing, resolve: finish } = Promise.withResolvers<TurnResult>();
    const turnsStarted: Array<Turn> = [
      fakeTurn(),
      { send: () => null, cancel: () => {}, done: finishing },
    ];
    const start: StartTurn = () => turnsStarted.shift() ?? fakeTurn();
    deliverTo(sessionId, 'work', start);
    toolCalls.noteToolUse(sessionId, {
      id: 'call-report',
      name: 'Bash',
      label: 'sleep',
      startedAt: new Date().toISOString(),
    });
    await pauseAllModule.pauseAll(userId);
    toolCalls.noteToolResult(sessionId, 'call-report');
    await becomes(() => turns.runningTurn(sessionId) === undefined);
    expect(turns.runningTurn(sessionId)).toBeUndefined();
    expect(reported).toEqual([]);
    await pauseAllModule.resumeAll(userId);
    expect(turns.runningTurn(sessionId)).toBeDefined();
    finish(result());
    await firstReport;
    expect(reported).toEqual([{ ended: 'finished', interruptions: 1 }]);
  });

  // Bug caught (Medium tier): a worker cut by Pause all, then killed while held, left its cut run
  // counted, so the report of the work it was given afterwards said it was interrupted once.
  test('a kill of a worker held after a cut leaves its next report no interruption', async () => {
    const reports = await import('../modules/sessions/reports');
    const toolCalls = await import('../modules/sessions/toolCalls');
    const sessionId = await newSession();
    const reported: Array<number> = [];
    const dispatcher = {
      wake: (report: { interruptions: number }) => {
        reported.push(report.interruptions);
      },
    };
    reports.reportTo(sessionId, dispatcher);
    deliverTo(sessionId, 'work', () => fakeTurn());
    toolCalls.noteToolUse(sessionId, {
      id: 'call-kill',
      name: 'Bash',
      label: 'sleep',
      startedAt: new Date().toISOString(),
    });
    await pauseAllModule.pauseAll(userId);
    toolCalls.noteToolResult(sessionId, 'call-kill');
    await becomes(() => turns.heldCount(sessionId) === 1);
    expect(turns.heldCount(sessionId)).toBe(1);
    turns.dropAllHeld(userId);
    expect(reported).toEqual([]);
    reports.reportTo(sessionId, dispatcher);
    deliverTo(sessionId, 'new work', () => ({
      send: () => null,
      cancel: () => {},
      done: Promise.resolve(result()),
    }));
    await becomes(() => reported.length > 0);
    expect(reported).toEqual([0]);
  });

  // Bug caught (Medium tier): a run the owner stopped while it waited for its services, before its
  // agent was spawned, counted in its dispatcher's report as an interruption though the agent never
  // saw it; a run stopped after the spawn must still count.
  test.each([
    { name: 'before its agent was spawned', unopened: true, interruptions: 0 },
    { name: 'after its agent was spawned', unopened: false, interruptions: 1 },
  ])(
    'a run stopped $name reports $interruptions interruptions',
    async ({ unopened, interruptions }) => {
      const reports = await import('../modules/sessions/reports');
      const sessionId = await newSession();
      const reported: Array<number> = [];
      const { promise: reportArrived, resolve: arrived } = Promise.withResolvers<void>();
      reports.reportTo(sessionId, {
        wake: (report) => {
          reported.push(report.interruptions);
          arrived();
        },
      });
      const stoppedTurn = (): Turn => {
        const { promise, resolve } = Promise.withResolvers<TurnResult>();
        return {
          send: () => null,
          cancel: () => {
            resolve(
              result({
                cancelled: true,
                ...(unopened
                  ? { unopened: { id: crypto.randomUUID(), prompt: 'work', carried: [] } }
                  : {}),
              }),
            );
          },
          done: promise,
        };
      };
      const finishing = Promise.withResolvers<TurnResult>();
      const turnsStarted: Array<Turn> = [
        stoppedTurn(),
        { send: () => null, cancel: () => {}, done: finishing.promise },
      ];
      const start: StartTurn = () => turnsStarted.shift() ?? fakeTurn();
      deliverTo(sessionId, 'work', start);
      await pauseAllModule.stopAll(userId);
      await pauseAllModule.resumeAll(userId);
      finishing.resolve(result());
      await reportArrived;
      expect(reported).toEqual([interruptions]);
    },
  );

  // Bug caught: the pause reaching another user's sessions.
  test("holds only the pressing user's sessions", async () => {
    await restoreHoldOfEverySession();
    const run = recorder();
    const strangerSession = crypto.randomUUID();
    await Session.create({ id: strangerSession, accountId: otherAccountId, userId: otherUserId });
    deliverTo(strangerSession, 'not yours', run.start, otherUserId);
    expect(run.prompts).toEqual(['not yours']);
    expect(await pauseAllModule.findPauseAll(otherUserId)).toMatchObject({ allPaused: false });
    await pauseAllModule.resumeAll(userId);
  });
});
