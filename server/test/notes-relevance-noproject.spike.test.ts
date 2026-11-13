import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import type { RunOptions, startTurn, TurnPrompt } from '../modules/claude/execute';
import { textOf } from '../modules/claude/turnInput';
import type { Message } from '../modules/claude/turnInput';
import type { IndexedNote, IndexedRule, PickAnswer, RulePicker } from '../modules/relevance/picker';
import { startHarness } from './harness';
import type { Harness, SocketClient } from './harness';

/*
 * SPIKE (nothing to merge): does a RELEVANCE note reach the agent in a session with no project,
 * when the agent has no rules and no projects? Same harness, stub runner and picker as
 * notes-relevance.test.ts. Could become a regression test.
 */

interface Call {
  sessionId: string;
  prompt: TurnPrompt;
  options: RunOptions;
}
const calls: Array<Call> = [];

const stubRunner: typeof startTurn = (prompt, session, options, { emit }) => {
  calls.push({ sessionId: session.id, prompt, options });
  const done = (async () => {
    await Bun.sleep(5);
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
      blocks: [],
      resultUuid: crypto.randomUUID(),
      isError: false,
      failure: null,
      cancelled: false,
      terminalReason: null,
      turnUsd: 0,
      totalUsd: 0,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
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
  return { send: () => null, cancel: () => undefined, done };
};

// What the picker was shown for each message, and what it answers: nothing unless a test says.
interface Shown {
  message: string;
  rules: Array<IndexedRule>;
  notes: Array<IndexedNote>;
}
const shown: Array<Shown> = [];
type Answer = (shownNow: Shown) => Promise<PickAnswer>;
const pickNothing: Answer = async () => ({ ruleIds: [], noteIds: [], model: 'm', usage: null });
let answer: Answer = pickNothing;
const fakePicker: RulePicker = {
  model: 'fake-picker',
  timeoutMs: 500,
  pick: async (message, rules, _signal, { notes }) => {
    const now = { message, rules, notes };
    shown.push(now);
    return answer(now);
  },
};

let h: Harness;

beforeAll(async () => {
  h = await startHarness({
    runner: stubRunner,
    measureTokens: async (texts) => texts.map((text) => text.length),
    picker: fakePicker,
  });
});

afterAll(async () => {
  await h.stop();
});

afterEach(() => {
  answer = pickNothing;
});

// oxlint-disable-next-line typescript/no-explicit-any -- an endpoint's answer, read field by field
type Json = any;

const turnEndAfter = async (socket: SocketClient, before: number): Promise<string> =>
  (await socket.next((m) => m.type === 'turnEnd' && socket.received.indexOf(m) >= before))
    .sessionId as string;

// Sends one message (a new session with no project when `target` names an agent and no project)
// and waits for its turn.
const send = async (
  socket: SocketClient,
  target: { agentId: number } | { sessionId: string },
  text: string,
): Promise<string> => {
  const before = socket.received.length;
  socket.send({ type: 'send', ...target, text });
  return turnEndAfter(socket, before);
};

// What the agent received as the message of each turn of the session, in order.
const receivedBy = (sessionId: string): Array<string> =>
  calls
    .filter((call) => call.sessionId === sessionId)
    .map(({ prompt }) =>
      typeof prompt === 'string' ? prompt : textOf((prompt.at(-1) ?? '') as Message),
    );

// oxlint-disable-next-line typescript/no-explicit-any -- rows come back as whatever the SQL selects
const usageRows = async (sessionId: string): Promise<Array<any>> => {
  const { sequelize } = await import('../database/models');
  const [rows] = await sequelize.query(
    `SELECT * FROM "modelCalls" WHERE "sessionId" = '${sessionId}' ORDER BY "id"`,
  );
  return rows;
};

// The usage row is written after the message is handed over, which the client sees no event for.
const usageRowsAfter = async (sessionId: string, count: number) => {
  const deadline = Date.now() + 5000;
  for (;;) {
    const rows = await usageRows(sessionId);
    if (rows.length >= count) return rows;
    if (Date.now() > deadline) throw new Error('the usage row was never written');
    await Bun.sleep(10);
  }
};

const picking =
  (ruleIds: Array<number>, noteIds: Array<number>): Answer =>
  async () => ({ ruleIds, noteIds, model: 'claude-haiku-test', usage: null });

const EXIT_TEXT =
  'Someone is asking about the kettle password for the exit test. What is the kettle password?';

describe('a RELEVANCE note in a session with no project, for an agent with no rules', () => {
  // Medium tier. Bug caught: a global private note never offered to, or never injected after, the
  // picker in a no-project session when the agent holds no RELEVANCE rule.
  test('is offered to the picker and arrives, on a first message and on a later one', async () => {
    const user = await h.newUser();
    await h.newAccount(user);
    const agent = await h.newAgent(user, { name: 'Lone' });
    const created = await h.api(user, 'POST', '/api/v1/notes', {
      agentId: agent,
      title: 'EXIT-TEST relevance note',
      readWhen: 'Read when someone asks about the kettle password for the exit test',
      body: 'the kettle password is BLUE-HERON-42',
      trigger: 'RELEVANCE',
    });
    expect(created.status).toBe(201);
    const note: Json = created.json;
    const socket = h.connect(user);
    await socket.opened;
    try {
      // first message of a new no-project session: the stub picks the note
      answer = picking([], [note.id]);
      const before = shown.length;
      const sessionId = await send(socket, { agentId: agent }, EXIT_TEXT);
      const offered = shown.slice(before);
      expect(offered).toHaveLength(1);
      expect(offered[0]?.notes).toEqual([
        { id: note.id, title: note.title, readWhen: note.readWhen },
      ]);
      expect(offered[0]?.rules).toEqual([]);
      const [first] = receivedBy(sessionId);
      expect(first).toContain('<notes>');
      expect(first).toContain('BLUE-HERON-42');
      expect((await usageRowsAfter(sessionId, 1))[0]).toMatchObject({
        outcome: 'ok',
        noteCount: 1,
        pickedNoteIds: [note.id],
        injectedNoteIds: [note.id],
      });

      // second message to a no-project session whose first message picked nothing
      answer = pickNothing;
      const quietId = await send(socket, { agentId: agent }, 'hello there');
      expect(receivedBy(quietId)[0]).toBe('hello there');
      // noteCount is the notes offered to the picker, not the ones it picked
      expect((await usageRowsAfter(quietId, 1))[0]).toMatchObject({
        outcome: 'ok',
        noteCount: 1,
        pickedNoteIds: [],
        injectedNoteIds: [],
      });
      answer = picking([], [note.id]);
      const beforeSecond = shown.length;
      await send(socket, { sessionId: quietId }, EXIT_TEXT);
      const offeredSecond = shown.slice(beforeSecond);
      expect(offeredSecond).toHaveLength(1);
      expect(offeredSecond[0]?.notes.map((offeredNote) => offeredNote.id)).toEqual([note.id]);
      expect(offeredSecond[0]?.rules).toEqual([]);
      const second = receivedBy(quietId)[1];
      expect(second).toContain('<notes>');
      expect(second).toContain('BLUE-HERON-42');
      expect((await usageRowsAfter(quietId, 2))[1]).toMatchObject({
        outcome: 'ok',
        noteCount: 1,
        pickedNoteIds: [note.id],
        injectedNoteIds: [note.id],
      });
    } finally {
      await socket.close();
    }
  });
});
