import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Turn, TurnResult } from '../modules/claude/execute';
import type { StartTurn } from '../modules/sessions/turns';
import type { PauseAllState } from '../../shared/validation/PauseAll';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * The state the owner's Pause all bar is drawn from (modules/sessions/pauseAll.ts findPauseAll and
 * the pushes of it) while a Pause all or Resume all happens between the read and the push. High tier
 * (the bar tells the owner whether agents may run). Kept apart from pause-all.test.ts, which another
 * branch edits. Run with the compose stack up: see harness.ts.
 */

let db: ScratchDatabase;
let turns: typeof import('../modules/sessions/turns');
let pauseAllModule: typeof import('../modules/sessions/pauseAll');
let Session: typeof import('../database/models/Session').default;
let sequelizeInstance: typeof import('../database/models').sequelize;
let userId: number;
let accountId: number;

beforeAll(async () => {
  db = await startScratchDatabase();
  const { default: User } = await import('../database/models/User');
  const { default: Account } = await import('../database/models/Account');
  userId = (await User.create({ email: 'snap@test.local', password: 'unused', name: 'S' })).id;
  accountId = (await Account.create({ userId, name: 'Claude', weeklyReset: new Date() })).id;
  ({ default: Session } = await import('../database/models/Session'));
  ({ sequelize: sequelizeInstance } = await import('../database/models'));
  turns = await import('../modules/sessions/turns');
  pauseAllModule = await import('../modules/sessions/pauseAll');
});

afterAll(async () => {
  await db.stop();
});

const holdingTurn = (): Turn => {
  const { promise, resolve } = Promise.withResolvers<TurnResult>();
  return {
    send: () => null,
    cancel: () => {
      resolve({
        blocks: [],
        resultUuid: crypto.randomUUID(),
        isError: false,
        cancelled: true,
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
      });
    },
    done: promise,
  };
};

const startsHoldingTurn: StartTurn = () => holdingTurn();

const runningSession = async (): Promise<string> => {
  const id = crypto.randomUUID();
  await Session.create({ id, accountId, userId });
  turns.deliver({ sessionId: id, userId, agentId: 1 }, 'go', startsHoldingTurn, true);
  return id;
};

// Holds the first read of which sessions are retired or stopped (the await inside findPauseAll)
// until `release` is called, and says when that read has begun.
const gateFirstStandingRead = (): { reached: Promise<void>; release: () => void } => {
  const reached = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const original = sequelizeInstance.query.bind(sequelizeInstance);
  let gated = false;
  const patched = (async (...args: Parameters<typeof original>) => {
    const [sql] = args;
    if (!gated && typeof sql === 'string' && sql.includes('"holdStopped" FROM "sessions"')) {
      gated = true;
      reached.resolve();
      await released.promise;
      sequelizeInstance.query = original;
    }
    return original(...args);
  }) as typeof sequelizeInstance.query;
  sequelizeInstance.query = patched;
  return { reached: reached.promise, release: () => released.resolve() };
};

describe('the Pause all state the bar shows', () => {
  // High: a state that mixes before and after a Resume all (allPaused true with toStop 0 and no
  // time), which the bar draws as a pause with nothing to stop.
  test('a state read while Resume all happens is wholly before or wholly after it', async () => {
    await runningSession();
    await pauseAllModule.pauseAll(userId);
    const gate = gateFirstStandingRead();
    const reading = pauseAllModule.findPauseAll(userId);
    await gate.reached;
    await pauseAllModule.resumeAll(userId);
    gate.release();
    const state = await reading;
    if (state.allPaused) {
      expect(state.toStop).toBeGreaterThan(0);
      expect(state.pausedAt).not.toBeNull();
      expect(state.kind).not.toBeNull();
    } else {
      expect(state).toMatchObject({ toStop: 0, pausedAt: null, kind: null });
    }
  });

  // High: the push of an earlier read landing after the Resume all's own push, so the bar shows the
  // pause still on after the owner resumed, until the next push or a reload.
  test('a push that began before Resume all never lands after the pushes Resume all made', async () => {
    const { setRowUpdatePublisher } = await import('../modules/library/rowUpdated');
    const pushed: Array<PauseAllState> = [];
    setRowUpdatePublisher((pushUser, message) => {
      if (pushUser === userId && message.type === 'rowUpdated' && message.kind === 'pauseAll') {
        pushed.push(message.row);
      }
    });
    const covered = await runningSession();
    await pauseAllModule.pauseAll(userId);
    const gate = gateFirstStandingRead();
    // a message held for the covered session changes the counts, which schedules a push
    turns.deliver({ sessionId: covered, userId, agentId: 1 }, 'held', startsHoldingTurn, true);
    await gate.reached;
    await pauseAllModule.resumeAll(userId);
    gate.release();
    await Bun.sleep(100);
    setRowUpdatePublisher(() => undefined);
    expect(pushed.length).toBeGreaterThan(0);
    expect(pushed.at(-1)?.allPaused).toBe(false);
  });
});
