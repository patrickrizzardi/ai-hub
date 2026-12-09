import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { startTurn } from '../modules/claude/execute';
import { sequelize } from '../database/models';
import Session from '../database/models/Session';
import { OwnerReplyFailure, parseVerdict } from '../modules/sessions/ownerReplyModel';
import type {
  OwnerReplyAnswer,
  OwnerReplyModel,
  OwnerReplyVerdict,
} from '../modules/sessions/ownerReplyModel';
import { openRun } from '../modules/sessions/runLog';
import { markWaiting } from '../modules/sessions/runState';
import type { TurnEnded } from '../modules/sessions/turns';
import { startHarness } from './harness';
import type { Harness, SocketClient } from './harness';

/*
 * What lights a session's dot when its work is not really idle (shared/validation/Session.ts
 * ownerWait, agentsRunning, active), through the real app, websocket and database. Runs are opened
 * and closed through the run log the turns use (runLog.ts openRun), so no agent runs; the Haiku call
 * that reads a last reply is replaced at its seam, and what the hub does with the answer is the
 * real code. Medium tier: the flows a client reads. The verdict parser reads untrusted model output
 * (High tier), tested as a table.
 */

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

const answering = (verdict: OwnerReplyAnswer['verdict']): OwnerReplyAnswer => ({
  verdict,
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

// A push of the session whose row satisfies `match`.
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

const settle = async (): Promise<void> => {
  await Bun.sleep(100);
};

// Bug caught: a session that ended by asking Chief a question reading as idle, so its dot goes dark
// and the question sits unseen. High tier (the ask): the finished run's last reply read as waiting
// reports ownerWait reply and active over GET and in the pushed row, and a finished reply that
// needs nothing reads idle.
describe('a session whose last reply waits on the owner is active', () => {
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
    await settle();
    expect(await dotFields(owner, sessionId)).toEqual({
      state: 'idle',
      ownerWait: null,
      agentsRunning: 0,
      active: false,
    });
    expect(await ownerReplyOf(sessionId)).toBe('done');
    await owner.socket.close();
  });

  // Bug caught: a session Chief set aside (retired) while it waited on him still glowing and
  // counting as "needs you" in its project, with nothing but a new message to clear it. Medium
  // tier: a retired session reads ownerWait null and idle; bringing it back shows the wait again.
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

  // Bug caught: the closing reply of a real turn never reaching the read, or a verdict outliving
  // Chief's answer so the dot keeps glowing after he replied. Medium tier (the user flow): a
  // session the owner starts over the socket ends asking, reads waiting, and Chief's next message
  // clears it.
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
    await settle();
    expect(await dotFields(owner, sessionId)).toMatchObject({ ownerWait: null, active: false });
    await owner.socket.close();
  });

  // Bug caught: a verdict that lands after Chief's message cleared it, on a paused session that
  // holds the message and so opens no run to clear it again, leaving the dot glowing amber with
  // nothing waiting on him. High tier (data integrity): the verdict of a run is dropped when the
  // owner's message came after that run closed.
  test('a verdict that lands after the owner’s message to a paused session is dropped', async () => {
    const owner = await setUpOwner();
    const release = Promise.withResolvers<void>();
    classifyWith = async () => {
      await release.promise;
      return answering('waiting');
    };
    runnerReply = 'Should I go ahead?';
    const before = classified.length;
    owner.socket.send({ type: 'send', agentId: owner.agentId, text: 'Start' });
    const ended = await owner.socket.next((m) => m.type === 'turnEnd');
    const sessionId = ended.sessionId as string;
    while (classified.length === before) await Bun.sleep(5);

    owner.socket.send({ type: 'pause', sessionId });
    await pushedRow(
      owner,
      sessionId,
      (row) => (row as DotRow & { pause: string }).pause === 'paused',
    );
    owner.socket.send({ type: 'send', sessionId, text: 'Yes, go ahead' });
    await owner.socket.next((m) => m.type === 'sent' && m.sessionId === sessionId);
    await settle();
    release.resolve();
    await settle();

    expect(await ownerReplyOf(sessionId)).toBeNull();
    expect(await dotFields(owner, sessionId)).toEqual({
      state: 'idle',
      ownerWait: null,
      agentsRunning: 0,
      active: false,
    });
    await owner.socket.close();
  });

  // Bug caught: a failed read taken for done, which hides a question for good. High tier (Fail
  // Fast): a failed, timed-out or unparseable read stores unknown, which counts as active and is
  // recorded as an error.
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

  // Bug caught: a verdict from a run that has since been followed by another landing over the new
  // run's state, so a session that is working again shows a stale question. High tier (data
  // integrity): a verdict that arrives after a newer run opened is dropped.
  test('a verdict that lands after a newer run opened is dropped', async () => {
    const owner = await setUpOwner();
    const sessionId = await makeSession(owner);
    const release = Promise.withResolvers<void>();
    classifyWith = async () => {
      await release.promise;
      return answering('waiting');
    };
    const before = classified.length;
    run(owner, sessionId).close(turnEnded(owner, sessionId, 'Which one?'));
    while (classified.length === before) await Bun.sleep(5);
    const newer = run(owner, sessionId);
    await pushedRow(owner, sessionId, (row) => row.state === 'running');
    await settle();
    release.resolve();
    await settle();
    expect(await ownerReplyOf(sessionId)).toBeNull();
    classifyWith = async () => Promise.resolve(answering('done'));
    newer.close(turnEnded(owner, sessionId, 'Done.'));
    await owner.socket.close();
  });

  // Bug caught: a model call (usage on the owner's subscription) for a run nobody reads the reply
  // of: a worker's reply goes to its lead, and a stopped or empty run asks nothing. Medium tier:
  // only a finished run of a session the list shows as a row, with a reply, makes the call.
  test('no call is made for a worker, a stopped run or an empty reply', async () => {
    const owner = await setUpOwner();
    const projectId = await h.newProject(owner.user, 'Project');
    const lead = await makeSession(owner, null, projectId);
    const worker = await makeSession(owner, lead, projectId);
    const calls = classified.length;
    classifyWith = async () => Promise.resolve(answering('waiting'));
    run(owner, worker).close(turnEnded(owner, worker, 'Which one?'));
    run(owner, lead).close(turnEnded(owner, lead, 'Which one?', { cancelled: true }));
    run(owner, lead).close(turnEnded(owner, lead, ''));
    await settle();
    expect(classified.length).toBe(calls);
    expect([await ownerReplyOf(worker), await ownerReplyOf(lead)]).toEqual([null, null]);
    await owner.socket.close();
  });

  // Bug caught: an open question to Chief costing a model call, or not lighting the session. Medium
  // tier: while a run is blocked on ask_user_question the session reads question, with no call.
  test('an open question reads question with no model call', async () => {
    const owner = await setUpOwner();
    const sessionId = await makeSession(owner);
    const calls = classified.length;
    const open = run(owner, sessionId);
    const resume = markWaiting(sessionId, 'owner');
    await settle();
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

// Bug caught: a session that waits on agents below it reading idle, and its row not being pushed
// when they start or stop, so the dot and its project never light. High tier (the ask, at depth):
// agentsRunning counts the running sessions anywhere below, active follows it, and the rows above a
// session are pushed when its run opens and closes.
describe('a session with a running agent anywhere below it is active', () => {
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

  // Bug caught: another user's running session lighting a stranger's session, or counting across
  // two trees. High tier (authorization boundary): the count reads only the session's own tree.
  test('a running session in another tree or another user is not counted', async () => {
    const owner = await setUpOwner();
    const other = await setUpOwner();
    const top = await makeSession(owner);
    const elsewhere = await makeSession(owner);
    const strangers = await makeSession(other);
    const here = run(owner, elsewhere);
    const there = run(other, strangers);
    await settle();
    expect(await dotFields(owner, top)).toMatchObject({ agentsRunning: 0, active: false });
    here.close(turnEnded(owner, elsewhere, '', { cancelled: true }));
    there.close(turnEnded(other, strangers, '', { cancelled: true }));
    await owner.socket.close();
    await other.socket.close();
  });
});

describe('parseVerdict reads only the two verdicts', () => {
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
  ])('%j reads %j', (answer, expected) => {
    expect(parseVerdict(answer)).toBe(expected);
  });
});
