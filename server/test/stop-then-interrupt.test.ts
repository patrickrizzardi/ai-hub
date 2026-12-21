import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Turn, TurnResult } from '../modules/claude/execute';
import type { StartTurn } from '../modules/sessions/turns';
import { startScratchDatabase } from './harness';
import { settleHubWork } from './settleHubWork';
import type { ScratchDatabase } from './harness';

/*
 * A Stop and an interrupt on the same turn (modules/sessions/turns.ts stopTurn, startInterrupted.ts)
 * over the real turns module and a scratch database, with a stand-in for the agent runner that ends
 * only when the test says so, as a real turn ends some time after its cancel. Medium tier (the
 * interrupt flow): what the owner stopped must not run, and what the interrupt carries must.
 */

let db: ScratchDatabase;
let turns: typeof import('../modules/sessions/turns');
let interrupted: typeof import('../modules/sessions/startInterrupted');
let Session: typeof import('../database/models/Session').default;
let userId: number;
let accountId: number;

beforeAll(async () => {
  db = await startScratchDatabase();
  const { default: User } = await import('../database/models/User');
  const { default: Account } = await import('../database/models/Account');
  userId = (await User.create({ email: 'si@test.local', password: 'unused', name: 'S' })).id;
  accountId = (await Account.create({ userId, name: 'Claude', weeklyReset: new Date() })).id;
  ({ default: Session } = await import('../database/models/Session'));
  turns = await import('../modules/sessions/turns');
  interrupted = await import('../modules/sessions/startInterrupted');
});

afterAll(async () => {
  await db.stop();
});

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

interface StoppedBeforeSpawn {
  turn: Turn;
  openingId: string;
  endStopped: (undelivered: TurnResult['undelivered']) => void;
}

// A turn stopped before its agent was spawned: it keeps running after cancel() until the test ends it,
// and then hands back its first message as `unopened`, with what was sent into it as `undelivered`.
const startRecorder = (): {
  start: StartTurn;
  prompts: Array<unknown>;
  started: Array<StoppedBeforeSpawn>;
} => {
  const prompts: Array<unknown> = [];
  const started: Array<StoppedBeforeSpawn> = [];
  const start: StartTurn = (prompt, _resume, carried, { openingId }) => {
    prompts.push(prompt);
    const { promise, resolve } = Promise.withResolvers<TurnResult>();
    const turn: Turn = { send: () => null, cancel: () => undefined, done: promise };
    started.push({
      turn,
      openingId,
      endStopped: (undelivered) => {
        resolve(
          result({ cancelled: true, undelivered, unopened: { id: openingId, prompt, carried } }),
        );
      },
    });
    return turn;
  };
  return { start, prompts, started };
};

const newSession = async (): Promise<string> => {
  const id = crypto.randomUUID();
  await Session.create({ id, accountId, userId });
  return id;
};

const endLastTurn = async (recorder: ReturnType<typeof startRecorder>): Promise<void> => {
  const settled = settleHubWork();
  recorder.started.at(-1)?.endStopped([]);
  await settled;
};

const interruptWith = async (
  sessionId: string,
  text: string,
  start: StartTurn,
  stopping: NonNullable<ReturnType<typeof turns.stopTurn>>,
): Promise<void> => {
  interrupted.startInterrupted(await stopping, {
    sessionId,
    userId,
    agentId: 1,
    text,
    start,
    emit: () => undefined,
    onSent: undefined,
    from: null,
  });
};

describe('a Stop and an interrupt on one turn', () => {
  // Bug caught: the interrupt that follows a plain Stop before the stopped turn has ended carries the
  // first message the owner stopped into the next turn, so it runs anyway.
  test('Medium: an interrupt after a plain Stop carries only its own message', async () => {
    const sessionId = await newSession();
    const recorder = startRecorder();
    turns.deliver({ sessionId, userId, agentId: 1 }, 'first, to be stopped', recorder.start, true);
    const [first] = recorder.started;
    if (first === undefined) throw new Error('the first turn did not start');
    turns.runningTurn(sessionId)?.cancel();
    const stopping = turns.stopTurn(sessionId);
    if (stopping === null) throw new Error('the first turn was no longer running');
    first.endStopped([{ id: crypto.randomUUID(), text: 'sent into it, to be stopped' }]);
    await interruptWith(sessionId, 'the interrupt', recorder.start, stopping);
    expect(recorder.prompts).toEqual(['first, to be stopped', 'the interrupt']);
    await endLastTurn(recorder);
  });

  // Bug caught: a fix that drops the stopped turn's messages for every interrupt, so an interrupt on
  // a turn nobody stopped loses what the owner sent it.
  test('Medium: an interrupt on a turn nobody stopped still carries its first message', async () => {
    const sessionId = await newSession();
    const recorder = startRecorder();
    turns.deliver({ sessionId, userId, agentId: 1 }, 'first, not stopped', recorder.start, true);
    const [first] = recorder.started;
    if (first === undefined) throw new Error('the first turn did not start');
    const stopping = turns.stopTurn(sessionId);
    if (stopping === null) throw new Error('the first turn was no longer running');
    first.endStopped([]);
    await interruptWith(sessionId, 'the interrupt', recorder.start, stopping);
    expect(recorder.prompts).toEqual([
      'first, not stopped',
      ['first, not stopped', 'the interrupt'],
    ]);
    await endLastTurn(recorder);
  });
});
