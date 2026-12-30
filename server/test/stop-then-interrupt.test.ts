import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Turn, TurnResult } from '../modules/claude/execute';
import type { SessionEvent } from '../../shared/validation/SessionEvent';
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
let heldStore: typeof import('../modules/sessions/heldStore');
let held: typeof import('../modules/sessions/heldHandOver');
let noting: typeof import('../modules/sessions/noting');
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
  held = await import('../modules/sessions/heldHandOver');
  heldStore = await import('../modules/sessions/heldStore');
  noting = await import('../modules/sessions/noting');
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
  stall: () => void;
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
    let askedByTurn = false;
    const turn: Turn = {
      send: (_message, id) => id ?? crypto.randomUUID(),
      cancel: () => undefined,
      cancelAsked: () => askedByTurn,
      done: promise,
    };
    started.push({
      turn,
      openingId,
      stall: () => {
        askedByTurn = true;
      },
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
  text: string | null,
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
  const stopThenSend = (
    sessionId: string,
    recorder: ReturnType<typeof startRecorder>,
    askCancel: (first: StoppedBeforeSpawn) => void = () => turns.runningTurn(sessionId)?.cancel(),
  ): { endStopped: () => void } => {
    turns.deliver({ sessionId, userId, agentId: 1 }, 'first, to be stopped', recorder.start, true);
    const [first] = recorder.started;
    const before = turns.sendInto(sessionId, 'sent before the Stop', null);
    if (first === undefined || before === null) throw new Error('the first turn did not start');
    askCancel(first);
    const after = turns.sendInto(sessionId, 'sent after the Stop', null);
    if (after === null) throw new Error('the first turn was no longer running');
    return {
      endStopped: () => {
        first.endStopped([
          { id: before, text: 'sent before the Stop' },
          { id: after, text: 'sent after the Stop' },
        ]);
      },
    };
  };

  const interruptStopped = (sessionId: string): NonNullable<ReturnType<typeof turns.stopTurn>> => {
    const stopping = turns.stopTurn(sessionId);
    if (stopping === null) throw new Error('the first turn was no longer running');
    return stopping;
  };

  // Bug caught: the interrupt that follows a plain Stop before the stopped turn has ended carries the
  // messages the owner stopped into the next turn, so they run anyway; and a fix that drops what the
  // owner sent after the Stop with them.
  test('Medium: an interrupt after a plain Stop carries what was sent after it, and only that', async () => {
    const sessionId = await newSession();
    const recorder = startRecorder();
    const { endStopped } = stopThenSend(sessionId, recorder);
    const stopping = interruptStopped(sessionId);
    endStopped();
    await interruptWith(sessionId, 'the interrupt', recorder.start, stopping);
    expect(recorder.prompts).toEqual([
      'first, to be stopped',
      ['sent after the Stop', 'the interrupt'],
    ]);
    await endLastTurn(recorder);
  });

  // Bug caught: a cancel the turn asks for itself (the stall watchdog, a client that went away) is not
  // seen as a Stop, so the interrupt that follows carries what the stopped turn left, which runs anyway.
  test('Medium: an interrupt after a stall stop carries what was sent after it, and only that', async () => {
    const sessionId = await newSession();
    const recorder = startRecorder();
    const { endStopped } = stopThenSend(sessionId, recorder, (first) => {
      first.stall();
    });
    const stopping = interruptStopped(sessionId);
    endStopped();
    await interruptWith(sessionId, 'the interrupt', recorder.start, stopping);
    expect(recorder.prompts).toEqual([
      'first, to be stopped',
      ['sent after the Stop', 'the interrupt'],
    ]);
    await endLastTurn(recorder);
  });

  // Bug caught: Force send, an interrupt with no text, relies on the stopped turn's undelivered
  // messages, so a message sent after the Stop is lost with the stopped ones.
  test('Medium: a Force send after a plain Stop delivers what was sent after it', async () => {
    const sessionId = await newSession();
    const recorder = startRecorder();
    const { endStopped } = stopThenSend(sessionId, recorder);
    const stopping = interruptStopped(sessionId);
    endStopped();
    await interruptWith(sessionId, null, recorder.start, stopping);
    expect(recorder.prompts).toEqual(['first, to be stopped', 'sent after the Stop']);
    await endLastTurn(recorder);
  });

  // Bug caught: a message sent after a plain Stop, with no interrupt following, is dropped with the
  // stopped turn though the chat shows it queued, so the owner's message is lost.
  test('Medium: a message sent after a plain Stop is delivered in a new turn once the stopped turn ends', async () => {
    const sessionId = await newSession();
    const recorder = startRecorder();
    const { endStopped } = stopThenSend(sessionId, recorder);
    endStopped();
    await recorder.started[0]?.turn.done;
    expect(recorder.prompts).toEqual(['first, to be stopped', 'sent after the Stop']);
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

describe('a message carried into the next turn', () => {
  // What the live chat gets when the model takes the message: the event execute.ts emits for a carried
  // id, through the wrapper every turn's events pass (noting.ts).
  const deliveredWords = (sessionId: string, id: string): string | undefined => {
    const events: Array<SessionEvent> = [];
    noting.noting(
      (event) => events.push(event),
      (event) => event,
    )({ type: 'messageDelivered', id, sessionId });
    const [event] = events;
    return event?.type === 'messageDelivered' ? event.text : undefined;
  };

  // Bug caught: a message an interrupt carries into the next turn is delivered with no words, so a page
  // that did not send it shows nothing until the turn is stored.
  test('Medium: an interrupt carries the words of the stopped turn’s messages with their delivery', async () => {
    const sessionId = await newSession();
    const recorder = startRecorder();
    turns.deliver({ sessionId, userId, agentId: 1 }, 'first, never opened', recorder.start, true);
    const [first] = recorder.started;
    if (first === undefined) throw new Error('the first turn did not start');
    const sentInto = turns.sendInto(sessionId, 'sent while it waited', null);
    if (sentInto === null) throw new Error('the first turn took no message');
    const stopping = turns.stopTurn(sessionId);
    if (stopping === null) throw new Error('the first turn was no longer running');
    first.endStopped([{ id: sentInto, text: 'sent while it waited' }]);
    await interruptWith(sessionId, 'the interrupt', recorder.start, stopping);
    expect([
      deliveredWords(sessionId, first.openingId),
      deliveredWords(sessionId, sentInto),
    ]).toEqual(['first, never opened', 'sent while it waited']);
    await endLastTurn(recorder);
  });

  // Bug caught: the same on a resume, where the held messages start one turn as its carried ids.
  test('Medium: a resume carries the words of the messages it held with their delivery', async () => {
    const sessionId = await newSession();
    const recorder = startRecorder();
    turns.holdDeliveries(sessionId, userId, 'owner');
    const heldIds: Array<string> = [];
    for (const text of ['held one', 'held two']) {
      turns.deliver(
        { sessionId, userId, agentId: 1, onSent: (id) => heldIds.push(id) },
        text,
        recorder.start,
        true,
      );
    }
    expect(held.releaseDeliveries(sessionId, 'owner')).toMatchObject({ count: 2, started: true });
    expect(heldIds.map((id) => deliveredWords(sessionId, id))).toEqual(['held one', 'held two']);
    await endLastTurn(recorder);
    await heldStore.flushed(sessionId);
  });
});
