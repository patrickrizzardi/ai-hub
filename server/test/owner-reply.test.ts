import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { startTurn } from '../modules/claude/execute';
import { sequelize } from '../database/models';
import Session from '../database/models/Session';
import { readOwnerReply } from '../modules/sessions/ownerReply';
import { OwnerReplyFailure, parseAnswer, parseVerdict } from '../modules/sessions/ownerReplyModel';
import type {
  OwnerReplyAnswer,
  OwnerReplyModel,
  OwnerReplyVerdict,
} from '../modules/sessions/ownerReplyModel';
import { openRun } from '../modules/sessions/runLog';
import type { ClosedRun } from '../modules/sessions/runLog';
import { markWaiting } from '../modules/sessions/runState';
import type { TurnEnded } from '../modules/sessions/turns';
import { startHarness } from './harness';
import type { Harness, SocketClient } from './harness';

let h: Harness;

let classifyWith: OwnerReplyModel['classify'] = async () =>
  Promise.reject(new Error('no ownerReplyModel set'));
const classified: Array<string> = [];
const seamModel: OwnerReplyModel = {
  model: 'fake-ownerReplyModel',
  timeoutMs: 1000,
  classify: async (reply, signal, token) => {
    classified.push(reply);
    return classifyWith(reply, signal, token);
  },
};

const answering = (
  verdict: OwnerReplyAnswer['verdict'],
  decision: OwnerReplyAnswer['decision'] = null,
): OwnerReplyAnswer => ({
  verdict,
  decision,
  model: 'fake-ownerReplyModel',
  usage: null,
});

let runnerReply = '';

const stubRunner: typeof startTurn = (_prompt, session, _options, { emit, openingId }) => {
  if (openingId !== undefined) {
    emit({ type: 'messageDelivered', id: openingId, sessionId: session.id });
  }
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
      blocks: [{ kind: 'answer' as const, text: runnerReply }],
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

beforeAll(async () => {
  h = await startHarness({ runner: stubRunner, ownerReplyModel: seamModel });
});

afterAll(async () => {
  await h.stop();
});

interface Owner {
  user: number;
  accountId: number;
  agentId: number;
  socket: SocketClient;
}

const setUpOwner = async (): Promise<Owner> => {
  const user = await h.newUser();
  const accountId = await h.newAccount(user);
  const agentId = await h.newAgent(user, { name: 'Lead', tools: ['Read'] });
  const socket = h.connect(user);
  await socket.opened;
  return { user, accountId, agentId, socket };
};

const makeSession = async (
  owner: Owner,
  parent: string | null = null,
  projectId: number | null = null,
): Promise<string> => {
  const id = crypto.randomUUID();
  await Session.create({
    id,
    userId: owner.user,
    accountId: owner.accountId,
    agentId: owner.agentId,
    title: 'work',
    parentSessionId: parent,
    projectId,
    noProject: projectId === null,
    originalBrief: parent === null ? null : 'brief',
  });
  return id;
};

const turnEnded = (
  owner: Owner,
  sessionId: string,
  reply: string,
  how: { cancelled?: boolean } = {},
): TurnEnded => ({
  sessionId,
  userId: owner.user,
  failure: null,
  interrupted: false,
  stalled: false,
  result: {
    blocks: reply === '' ? [] : [{ kind: 'answer', text: reply }],
    resultUuid: crypto.randomUUID(),
    isError: false,
    failure: null,
    cancelled: how.cancelled ?? false,
    terminalReason: null,
    turnUsd: 0,
    totalUsd: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    durationMs: 0,
    contextUsed: 10,
    contextMax: 200_000,
    undelivered: [],
    systemPrompt: [],
    stalled: false,
    contextNudgeTokens: 0,
    contextNudged: false,
  },
});

const run = (owner: Owner, sessionId: string): ReturnType<typeof openRun> =>
  openRun({ runId: crypto.randomUUID(), sessionId, userId: owner.user });

interface DotRow {
  state: string;
  ownerWait: string | null;
  agentsRunning: number;
  active: boolean;
}

const dotFields = async (owner: Owner, sessionId: string): Promise<DotRow> => {
  const { state, ownerWait, agentsRunning, active } = (
    await h.api(owner.user, 'GET', `/api/v1/sessions/${sessionId}`)
  ).json as DotRow;
  return { state, ownerWait, agentsRunning, active };
};

const pushedRow = async (
  owner: Owner,
  sessionId: string,
  match: (row: DotRow) => boolean,
): Promise<DotRow> =>
  (
    await owner.socket.next(
      (m) =>
        m.type === 'rowUpdated' && m.kind === 'session' && m.row.id === sessionId && match(m.row),
    )
  ).row;

const ownerReplyOf = async (sessionId: string): Promise<string | null> =>
  (await Session.findByPk(sessionId))?.ownerReply ?? null;

interface CallRow {
  purpose: string;
  outcome: string;
  model: string;
}

const callRows = async (sessionId: string): Promise<Array<CallRow>> => {
  const [rows] = await sequelize.query(
    `SELECT "purpose", "outcome", "model" FROM "modelCalls" WHERE "sessionId" = $1`,
    { bind: [sessionId] },
  );
  return rows as Array<CallRow>;
};

const closedRunOf = (
  owner: Owner,
  sessionId: string,
  lastReply: string,
  outcome: ClosedRun['outcome'] = 'finished',
): ClosedRun => ({
  runId: crypto.randomUUID(),
  sessionId,
  userId: owner.user,
  startedAt: new Date(),
  outcome,
  lastReply,
});

const heldClassifier = (verdict: OwnerReplyAnswer['verdict']) => {
  const called = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  classifyWith = async () => {
    called.resolve();
    await release.promise;
    return answering(verdict);
  };
  return { called: called.promise, release: () => release.resolve() };
};

const eventually = async (reached: () => Promise<boolean>): Promise<void> => {
  while (!(await reached())) await Bun.sleep(5);
};

describe('Medium: a session whose last reply waits on the owner is active', () => {
  test('waiting is stored, pushed and read over GET; done leaves the session idle', async () => {
    const owner = await setUpOwner();
    const sessionId = await makeSession(owner);
    classifyWith = async () => Promise.resolve(answering('waiting'));
    const asking = 'I found two ways to fix it. Which do you want, A or B?';
    run(owner, sessionId).close(turnEnded(owner, sessionId, asking));
    const pushed = await pushedRow(owner, sessionId, (row) => row.ownerWait === 'reply');
    expect([pushed.state, pushed.active]).toEqual(['idle', true]);
    expect(classified.at(-1)).toBe(asking);
    expect(await dotFields(owner, sessionId)).toEqual({
      state: 'idle',
      ownerWait: 'reply',
      agentsRunning: 0,
      active: true,
    });
    expect(await callRows(sessionId)).toEqual([
      { purpose: 'owner-reply', outcome: 'ok', model: 'fake-ownerReplyModel' },
    ]);

    const next = run(owner, sessionId);
    await pushedRow(owner, sessionId, (row) => row.state === 'running');
    expect(await dotFields(owner, sessionId)).toEqual({
      state: 'running',
      ownerWait: null,
      agentsRunning: 0,
      active: true,
    });
    expect(await ownerReplyOf(sessionId)).toBeNull();

    classifyWith = async () => Promise.resolve(answering('done'));
    next.close(turnEnded(owner, sessionId, 'Fixed with A. Tests pass.'));
    await pushedRow(owner, sessionId, (row) => row.state === 'idle');
    await eventually(async () => (await ownerReplyOf(sessionId)) === 'done');
    expect(await dotFields(owner, sessionId)).toEqual({
      state: 'idle',
      ownerWait: null,
      agentsRunning: 0,
      active: false,
    });
    await owner.socket.close();
  });

  test('a retired session no longer waits on the owner', async () => {
    const owner = await setUpOwner();
    const sessionId = await makeSession(owner);
    classifyWith = async () => Promise.resolve(answering('waiting'));
    run(owner, sessionId).close(turnEnded(owner, sessionId, 'Which do you want, A or B?'));
    await pushedRow(owner, sessionId, (row) => row.ownerWait === 'reply');
    await Session.update({ retired: true }, { where: { id: sessionId } });
    expect(await dotFields(owner, sessionId)).toEqual({
      state: 'idle',
      ownerWait: null,
      agentsRunning: 0,
      active: false,
    });
    await Session.update({ retired: false }, { where: { id: sessionId } });
    expect((await dotFields(owner, sessionId)).ownerWait).toBe('reply');
    await owner.socket.close();
  });

  test('a session started over the socket reads waiting, and the owner’s next message clears it', async () => {
    const owner = await setUpOwner();
    classifyWith = async () => Promise.resolve(answering('waiting'));
    runnerReply = 'Should I also rename the old endpoint?';
    owner.socket.send({ type: 'send', agentId: owner.agentId, text: 'Add the endpoint' });
    const ended = await owner.socket.next((m) => m.type === 'turnEnd');
    const sessionId = ended.sessionId as string;
    await pushedRow(owner, sessionId, (row) => row.ownerWait === 'reply');
    expect(classified.at(-1)).toBe(runnerReply);

    classifyWith = async () => Promise.resolve(answering('done'));
    runnerReply = 'Renamed it.';
    owner.socket.send({ type: 'send', sessionId, text: 'Yes, rename it' });
    const cleared = await pushedRow(owner, sessionId, (row) => row.ownerWait === null);
    expect(cleared.active).toBe(true);
    await owner.socket.next((m) => m.type === 'turnEnd');
    await eventually(async () => (await ownerReplyOf(sessionId)) === 'done');
    expect(await dotFields(owner, sessionId)).toMatchObject({ ownerWait: null, active: false });
    await owner.socket.close();
  });

  test('a verdict that lands after the owner’s message to a paused session is dropped', async () => {
    const owner = await setUpOwner();
    const sessionId = await makeSession(owner);
    owner.socket.send({ type: 'pause', sessionId });
    await pushedRow(
      owner,
      sessionId,
      (row) => (row as DotRow & { pause: string }).pause === 'paused',
    );
    const reading = heldClassifier('waiting');
    const finishedReading = readOwnerReply(
      closedRunOf(owner, sessionId, 'Should I go ahead?'),
      seamModel,
    );
    await reading.called;

    owner.socket.send({ type: 'send', sessionId, text: 'Yes, go ahead' });
    await owner.socket.next((m) => m.type === 'sent' && m.sessionId === sessionId);
    reading.release();
    await finishedReading;

    expect(await ownerReplyOf(sessionId)).toBeNull();
    expect(await dotFields(owner, sessionId)).toEqual({
      state: 'idle',
      ownerWait: null,
      agentsRunning: 0,
      active: false,
    });
    await owner.socket.close();
  });

  test.each([
    ['the call fails', 'error', async () => Promise.reject(new Error('cli down'))],
    [
      'the answer is not a verdict',
      'error',
      async () => Promise.reject(new OwnerReplyFailure('not a verdict', null, null)),
    ],
    [
      'the call outlives its cap',
      'timeout',
      async (_reply: string, signal: AbortSignal) =>
        new Promise<OwnerReplyAnswer>((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        }),
    ],
  ])('when %s the session reads unknown, still active', async (_name, outcome, failing) => {
    const owner = await setUpOwner();
    const sessionId = await makeSession(owner);
    classifyWith = failing;
    run(owner, sessionId).close(turnEnded(owner, sessionId, 'Shall I go ahead?'));
    await pushedRow(owner, sessionId, (row) => row.ownerWait === 'unknown');
    expect(await dotFields(owner, sessionId)).toEqual({
      state: 'idle',
      ownerWait: 'unknown',
      agentsRunning: 0,
      active: true,
    });
    expect((await callRows(sessionId)).map((row) => row.outcome)).toEqual([outcome]);
    await owner.socket.close();
  });

  test('a verdict that lands after a newer run opened is dropped', async () => {
    const owner = await setUpOwner();
    const sessionId = await makeSession(owner);
    const reading = heldClassifier('waiting');
    const finishedReading = readOwnerReply(closedRunOf(owner, sessionId, 'Which one?'), seamModel);
    await reading.called;
    const newer = run(owner, sessionId);
    await pushedRow(owner, sessionId, (row) => row.state === 'running');
    reading.release();
    await finishedReading;
    expect(await ownerReplyOf(sessionId)).toBeNull();
    classifyWith = async () => Promise.resolve(answering('done'));
    newer.close(turnEnded(owner, sessionId, 'Done.'));
    await owner.socket.close();
  });

  test('no call is made for a worker, a stopped run or an empty reply', async () => {
    const owner = await setUpOwner();
    const projectId = await h.newProject(owner.user, 'Project');
    const lead = await makeSession(owner, null, projectId);
    const worker = await makeSession(owner, lead, projectId);
    const calls = classified.length;
    classifyWith = async () => Promise.resolve(answering('waiting'));
    await readOwnerReply(closedRunOf(owner, worker, 'Which one?'), seamModel);
    for (const outcome of ['failed', 'stopped', 'interrupted', 'stalled'] as const) {
      await readOwnerReply(closedRunOf(owner, lead, 'Which one?', outcome), seamModel);
    }
    await readOwnerReply(closedRunOf(owner, lead, ''), seamModel);
    expect(classified.length).toBe(calls);
    expect([await ownerReplyOf(worker), await ownerReplyOf(lead)]).toEqual([null, null]);
    await readOwnerReply(closedRunOf(owner, lead, 'Which one?'), seamModel);
    expect(classified.length).toBe(calls + 1);
    expect(await ownerReplyOf(lead)).toBe('waiting');
    await owner.socket.close();
  });

  test('an open question reads question with no model call', async () => {
    const owner = await setUpOwner();
    const sessionId = await makeSession(owner);
    const calls = classified.length;
    const open = run(owner, sessionId);
    const resume = markWaiting(sessionId, 'owner');
    expect(await dotFields(owner, sessionId)).toEqual({
      state: 'waiting',
      ownerWait: 'question',
      agentsRunning: 0,
      active: true,
    });
    expect(classified.length).toBe(calls);
    resume();
    open.close(turnEnded(owner, sessionId, '', { cancelled: true }));
    await owner.socket.close();
  });
});

describe('Medium: a session with a running agent anywhere below it is active', () => {
  test('agentsRunning and active follow a grandchild, pushed up the chain', async () => {
    const owner = await setUpOwner();
    const top = await makeSession(owner);
    const middle = await makeSession(owner, top);
    const bottom = await makeSession(owner, middle);
    expect(await dotFields(owner, top)).toEqual({
      state: 'idle',
      ownerWait: null,
      agentsRunning: 0,
      active: false,
    });

    const working = run(owner, bottom);
    const topPush = await pushedRow(owner, top, (row) => row.agentsRunning === 1);
    const middlePush = await pushedRow(owner, middle, (row) => row.agentsRunning === 1);
    expect([topPush.active, topPush.state, middlePush.active]).toEqual([true, 'idle', true]);
    expect(await dotFields(owner, top)).toEqual({
      state: 'idle',
      ownerWait: null,
      agentsRunning: 1,
      active: true,
    });
    expect(await dotFields(owner, bottom)).toEqual({
      state: 'running',
      ownerWait: null,
      agentsRunning: 0,
      active: true,
    });

    const alsoWorking = run(owner, middle);
    await pushedRow(owner, top, (row) => row.agentsRunning === 2);
    classifyWith = async () => Promise.resolve(answering('done'));
    alsoWorking.close(turnEnded(owner, middle, '', { cancelled: true }));
    await pushedRow(owner, top, (row) => row.agentsRunning === 1);

    working.close(turnEnded(owner, bottom, '', { cancelled: true }));
    const idle = await pushedRow(owner, top, (row) => row.agentsRunning === 0);
    expect(idle.active).toBe(false);
    expect(await dotFields(owner, top)).toEqual({
      state: 'idle',
      ownerWait: null,
      agentsRunning: 0,
      active: false,
    });
    await owner.socket.close();
  });

  test('a running session in another tree or another user is not counted', async () => {
    const owner = await setUpOwner();
    const other = await setUpOwner();
    const top = await makeSession(owner);
    const elsewhere = await makeSession(owner);
    const strangers = await makeSession(other);
    const here = run(owner, elsewhere);
    const there = run(other, strangers);
    await pushedRow(owner, elsewhere, (row) => row.state === 'running');
    expect(await dotFields(owner, top)).toMatchObject({ agentsRunning: 0, active: false });
    here.close(turnEnded(owner, elsewhere, '', { cancelled: true }));
    there.close(turnEnded(other, strangers, '', { cancelled: true }));
    await owner.socket.close();
    await other.socket.close();
  });
});

describe('High: parseVerdict reads only the two verdicts, anything else is no verdict', () => {
  test.each<[string, OwnerReplyVerdict | null]>([
    ['{"verdict":"waiting"}', 'waiting'],
    ['{"verdict":"done"}', 'done'],
    ['```json\n{"verdict":"done"}\n```', 'done'],
    ['Sure: {"verdict":"waiting"}', 'waiting'],
    ['{"verdict":"maybe"}', null],
    ['{"verdict":"done","extra":1}', null],
    ['{"verdict":"Waiting"}', null],
    ['waiting', null],
    ['{"rules":[]}', null],
    ['', null],
    ['{"verdict":"waiting"', null],
    ['{"verdict":null}', null],
    ['null', null],
    ['[{"verdict":"done"}]', null],
    ['{"verdict":"done"} then {"verdict":"waiting"}', null],
  ])('%j reads %j', (answer, expected) => {
    expect(parseVerdict(answer)).toBe(expected);
  });
});

describe('High: parseAnswer names a decision only for a waiting verdict, as one clean line', () => {
  test.each<[string, ReturnType<typeof parseAnswer>]>([
    [
      '{"verdict":"waiting","decision":"Ship the migration?"}',
      { verdict: 'waiting', decision: 'Ship the migration?' },
    ],
    ['{"verdict":"waiting","decision":null}', { verdict: 'waiting', decision: null }],
    ['{"verdict":"waiting"}', { verdict: 'waiting', decision: null }],
    ['{"verdict":"done","decision":"Ship it?"}', { verdict: 'done', decision: null }],
    [
      '{"verdict":"waiting","decision":"  Pick\\n  one \\n"}',
      { verdict: 'waiting', decision: 'Pick one' },
    ],
    ['{"verdict":"waiting","decision":"   "}', { verdict: 'waiting', decision: null }],
    ['{"verdict":"waiting","decision":7}', null],
    ['{"verdict":"waiting","decision":"x","extra":1}', null],
  ])('%j reads %j', (answer, expected) => {
    expect(parseAnswer(answer)).toEqual(expected);
  });

  test('a decision longer than a title is cut to 200 characters', () => {
    const long = 'x'.repeat(500);
    expect(parseAnswer(`{"verdict":"waiting","decision":"${long}"}`)?.decision).toHaveLength(200);
  });
});
