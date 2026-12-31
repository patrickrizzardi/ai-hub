import { withDispatchCard } from './dispatchCard';
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { RunOptions, startTurn, TurnPrompt } from '../modules/claude/execute';
import type { HubToolDefinition } from '../modules/claude/tools';
import type { ToolText } from '../modules/claude/tools/contract';
import { predictedLine, timeBoxLine } from '../modules/board/spike';
import * as hubSettingsModule from '../modules/settings/hubSettings';
import { hubSettings, updateHubSettings } from '../modules/settings/hubSettings';
import { runningCount } from '../modules/sessions/turns';
import { holdAllDeliveries } from '../modules/sessions/allHold';
import { resumeAllDeliveries } from '../modules/sessions/heldHandOver';
import * as handBacksModule from '../modules/sessions/handBacks';
import { requestVerifierStarts } from '../modules/sessions/verifiers';
import { settleHubWork } from './settleHubWork';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { textOf } from '../modules/claude/turnInput';
import { untilFound } from './polling';

/*
 * Verifiers and the spike time box (modules/board/verify.ts, sessions/verifiers.ts, the time box in
 * board/triggers.ts): the real app, database, dispatch, turns and board wakes, with the agent runner
 * replaced by a stub (harness.ts, as in board-watch.test.ts), each hub tool called through the
 * handler its run was given. Medium tier: one integration test per contract of the flow, from a
 * worker's finishing move through the verifier sessions the hub launches to where the card lands.
 * The leader rule's refusal and the escalation's authority are High tier (permissions); they are
 * covered by the one escalation test, which walks the chain to the owner.
 */

interface Run {
  sessionId: string;
  prompt: string;
  options: RunOptions;
  // what was sent into the running turn
  sent: Array<string>;
  finished: boolean;
}

const runs: Array<Run> = [];

// A run stays open until release(name): one whose text starts `GATE <name>`, and every verifier's
// first run, under `V:<its session id>`, so a test calls its tools before it settles.
const gates = new Map<string, () => void>();
const release = (name: string): void => {
  gates.get(name)?.();
};

const VERIFYING = 'You are verifying card';

const newestText = (prompt: TurnPrompt): string =>
  typeof prompt === 'string' ? prompt : textOf(prompt.at(-1) ?? '');

const stubRunner: typeof startTurn = (prompt, session, options, { emit }) => {
  const text = newestText(prompt);
  const run: Run = { sessionId: session.id, prompt: text, options, sent: [], finished: false };
  runs.push(run);
  const ended = Promise.withResolvers<undefined>();
  let cancelled = false;
  const verifierRun =
    text.startsWith(VERIFYING) ||
    (text.includes('Carry on from where you stopped') &&
      runs.some(
        (earlier) => earlier.sessionId === session.id && earlier.prompt.startsWith(VERIFYING),
      ));
  const gate = /^GATE (\S+)/.exec(text)?.[1] ?? (verifierRun ? `V:${session.id}` : undefined);
  if (gate === undefined) ended.resolve(undefined);
  else gates.set(gate, () => ended.resolve(undefined));
  const done = (async () => {
    await Bun.sleep(5);
    await ended.promise;
    run.finished = true;
    emit({
      type: 'turnEnd',
      resultUuid: crypto.randomUUID(),
      isError: false,
      cancelled,
      terminalReason: null,
      undelivered: [],
      durationMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      sessionId: session.id,
    });
    return {
      blocks: [{ kind: 'answer' as const, text: `done: ${text.slice(0, 40)}` }],
      resultUuid: crypto.randomUUID(),
      isError: false,
      failure: null,
      cancelled,
      terminalReason: null,
      turnUsd: 0,
      totalUsd: 0,
      tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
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
  return {
    send: (message) => {
      if (run.finished) return null;
      run.sent.push(textOf(message));
      return crypto.randomUUID();
    },
    cancel: () => {
      cancelled = true;
      ended.resolve(undefined);
    },
    done,
  };
};

// Polls the stub's or the database's state, never a timer standing in for it.
const until = async <T>(find: () => T | undefined | Promise<T | undefined>): Promise<T> =>
  untilFound(find, { unlimited: true, intervalMs: 2 });

type Call = (tool: string, input: Record<string, unknown>) => Promise<string>;

const toolsOf =
  (run: Run): Call =>
  async (tool, input) => {
    const definition = (run.options.hubTools?.tools ?? []).find(
      (candidate: HubToolDefinition) => candidate.name === tool,
    );
    if (definition === undefined) throw new Error(`the run has no ${tool}`);
    const result = (await definition.handler(await withDispatchCard(tool, input), {
      signal: new AbortController().signal,
    })) as ToolText;
    return result.content.map((part) => part.text).join('\n');
  };

const BOARD_TOOLS = [
  'mcp__hub__read_task',
  'mcp__hub__accept_task',
  'mcp__hub__move_task',
  'mcp__hub__update_task',
  'mcp__hub__create_task',
];

let h: Harness;
let Task: typeof import('../database/models/Task').default;
let TaskVerification: typeof import('../database/models/TaskVerification').default;
let Session: typeof import('../database/models/Session').default;
let TaskEvent: typeof import('../database/models/TaskEvent').default;
let triggers: typeof import('../modules/board/triggers');

interface World {
  user: number;
  project: number;
  bossId: number;
  leadId: number;
  workerId: number;
  secId: number;
  codeId: number;
  testerId: number;
  readerId: number;
  fixerIds: Array<number>;
}

let w: World;

beforeAll(async () => {
  h = await startHarness({
    runner: stubRunner,
  });
  ({ default: Task } = await import('../database/models/Task'));
  ({ default: TaskVerification } = await import('../database/models/TaskVerification'));
  ({ default: Session } = await import('../database/models/Session'));
  ({ default: TaskEvent } = await import('../database/models/TaskEvent'));
  triggers = await import('../modules/board/triggers');
  const { default: Agent } = await import('../database/models/Agent');
  const user = await h.newUser();
  await h.newAccount(user);
  const { id: project } = await h.newHubProject(user, 'alpha');
  const agent = async (name: string, lens: string | null = null): Promise<number> => {
    const id = await h.newAgent(user, {
      name,
      tools: ['Read', ...BOARD_TOOLS],
      projectIds: [project],
    });
    if (lens !== null) await Agent.update({ verifierLens: lens }, { where: { id } });
    return id;
  };
  const [bossId, leadId, workerId] = [
    await agent('Boss'),
    await agent('Lead'),
    await agent('Worker'),
  ];
  const [secId, codeId, testerId] = [
    await agent('Sec', 'security'),
    await agent('Code', 'code'),
    await agent('Tester', 'test'),
  ];
  // a verifier whose own tool list names no board or CI tool: what it can read, its lens grants
  const readerId = await h.newAgent(user, {
    name: 'Reader',
    tools: ['Read'],
    projectIds: [project],
  });
  await Agent.update({ verifierLens: 'reader' }, { where: { id: readerId } });
  const fixerIds = [
    await h.newAgent(user, {
      name: 'Fixer A',
      tools: ['Read', 'Edit', ...BOARD_TOOLS],
      projectIds: [project],
    }),
    await h.newAgent(user, {
      name: 'Fixer B',
      tools: ['Read', 'Write', ...BOARD_TOOLS],
      projectIds: [project],
    }),
  ];
  for (const id of fixerIds) await Agent.update({ verifierLens: 'code' }, { where: { id } });
  const [bossSeat, leadSeat, workerSeat] = [
    await h.newSeat(user, bossId),
    await h.newSeat(user, leadId),
    await h.newSeat(user, workerId),
  ];
  await h.newLine(user, bossSeat, leadSeat);
  await h.newLine(user, leadSeat, workerSeat);
  w = { user, project, bossId, leadId, workerId, secId, codeId, testerId, readerId, fixerIds };
  const allowed = await h.api(user, 'PUT', '/api/v1/org/verifiers', {
    verifierAgentIds: [secId, codeId, testerId, readerId],
  });
  expect(allowed.status).toBe(200);
});

const endEveryRunAndItsWakes = async (): Promise<void> => {
  for (;;) {
    for (const open of gates.values()) open();
    gates.clear();
    await requestVerifierStarts(w.user);
    await settleHubWork();
    if (runningCount(w.user) === 0) return;
  }
};

afterEach(endEveryRunAndItsWakes);

afterAll(async () => {
  for (const open of gates.values()) open();
  // the settles and wakes those releases set off finish before the database closes
  await until(() => (runs.every((run) => run.finished) ? true : undefined));
  await ownerSocket?.close();
  await h.stop();
});

let ownerSocket: ReturnType<Harness['connect']> | undefined;

const startOwn = async (agentId: number, text: string): Promise<Run> => {
  ownerSocket ??= h.connect(w.user);
  await ownerSocket.opened;
  ownerSocket.send({ type: 'send', agentId, projectId: w.project, text });
  return until(() => runs.find((candidate) => candidate.prompt === text));
};

const runsOf = (sessionId: string): Array<Run> => runs.filter((run) => run.sessionId === sessionId);

// Dispatches `agentId` from the run, under a gate, and answers its first run.
const dispatchFrom = async (from: Run, agentId: number, gate: string): Promise<Run> => {
  const id = /^sessionId: (\S+)$/m.exec(
    await toolsOf(from)('dispatch_agent', {
      agentId,
      projectId: w.project,
      text: `GATE ${gate} work`,
    }),
  )?.[1];
  if (id === undefined) throw new Error('not dispatched');
  return until(() => runsOf(id)[0]);
};

// A queued card for the worker with one step, an exit test and the given lenses, written in one
// insert rather than through planning, which plan-tools.test.ts covers.
const queuedCard = async (
  title: string,
  extra: { verifyLenses?: Array<string>; failedVerifications?: number; notes?: string } = {},
): Promise<number> => {
  const { id } = await Task.create({
    userId: w.user,
    title,
    projectId: w.project,
    assignedAgentId: w.workerId,
    status: 'queued',
    exitTest: 'bun run test passes',
    ...extra,
  });
  const { default: TaskTodo } = await import('../database/models/TaskTodo');
  await TaskTodo.create({ taskId: id, userId: w.user, text: 'step', done: true });
  return id;
};

const CLAIMS = [{ criterion: 'bun run test passes', evidence: 'server/test/x.test.ts: 3 pass' }];

// A lead (started by the owner, or dispatched by `above`) and the worker it dispatched, the worker
// holding the card and finishing it with claims.
const finishedBy = async (
  gate: string,
  card: number,
  above?: Run,
  beforeFinishing: () => void = () => undefined,
  finishTo: 'done' | 'needsReview' = 'done',
): Promise<{ lead: Run; worker: Run }> => {
  const lead =
    above === undefined
      ? await startOwn(w.leadId, `GATE ${gate}-l lead`)
      : await dispatchFrom(above, w.leadId, `${gate}-l`);
  const worker = await dispatchFrom(lead, w.workerId, `${gate}-w`);
  const workerCall = toolsOf(worker);
  await workerCall('accept_task', { id: card });
  await until(() => (lead.sent.length > 0 ? true : undefined));
  lead.sent.splice(0);
  beforeFinishing();
  await workerCall('move_task', { id: card, to: finishTo, claims: CLAIMS });
  return { lead, worker };
};

// The verifier runs the hub launched for the card's latest round, once each has started.
const verifierRuns = async (card: number, count: number): Promise<Array<Run>> => {
  const rows = await until(async () => {
    const found = await TaskVerification.findAll({
      where: { taskId: card },
      order: [['id', 'ASC']],
    });
    return found.length >= count ? found : undefined;
  });
  const latest = Math.max(...rows.map((row) => row.round));
  return Promise.all(
    rows
      .filter((row) => row.round === latest)
      .map(async (row) => until(() => runsOf(row.sessionId)[0])),
  );
};

const cardOf = async (id: number): Promise<InstanceType<typeof Task>> =>
  until(async () => (await Task.findByPk(id)) ?? undefined);

describe('verifier lenses set with update_task', () => {
  const stuckCard = async (title: string): Promise<number> => {
    const { id } = await Task.create({
      userId: w.user,
      title,
      projectId: w.project,
      assignedAgentId: w.workerId,
      status: 'needsReview',
      exitTest: 'bun run test passes',
      claims: CLAIMS,
    });
    return id;
  };

  test('unknown lenses are refused with the valid list; known ones on a stuck card start the round', async () => {
    const card = await stuckCard('Stuck');
    const lead = await startOwn(w.leadId, 'GATE sk-l lead');
    const call = toolsOf(lead);
    const refused = await call('update_task', { id: card, verifyLenses: ['perf'] });
    expect(refused).toContain('"perf"');
    expect(refused).toContain('Valid lenses: code, reader, security, test');
    expect((await cardOf(card)).verifyLenses).toEqual([]);
    expect(await TaskVerification.count({ where: { taskId: card } })).toBe(0);

    expect(await call('update_task', { id: card, verifyLenses: ['test', 'code'] })).toContain(
      `Card #${card} saved`,
    );
    expect((await cardOf(card)).verifyLenses).toEqual(['test', 'code']);
    const verifiers = await verifierRuns(card, 2);
    expect(verifiers.every((run) => run.prompt.includes('server/test/x.test.ts: 3 pass'))).toBe(
      true,
    );

    const rows = await TaskVerification.findAll({ where: { taskId: card } });
    expect(rows.map((row) => row.leadSessionId)).toEqual([lead.sessionId, lead.sessionId]);

    await call('update_task', { id: card, verifyLenses: ['test', 'code', 'security'] });
    expect(await TaskVerification.count({ where: { taskId: card } })).toBe(2);
    for (const run of verifiers) {
      await toolsOf(run)('submit_verdict', { taskId: card, verdict: 'pass', findings: [] });
    }
    expect((await cardOf(card)).status).toBe('done');
  });
});

describe('a round with no lead session', () => {
  const needsReviewCard = async (title: string, finishedBy?: string): Promise<number> => {
    const { id } = await Task.create({
      userId: w.user,
      title,
      projectId: w.project,
      assignedAgentId: w.workerId,
      status: 'needsReview',
      exitTest: 'bun run test passes',
      claims: CLAIMS,
    });
    if (finishedBy !== undefined) {
      await TaskEvent.create({
        taskId: id,
        userId: w.user,
        fromStatus: 'inProgress',
        toStatus: 'needsReview',
        actorKind: 'agent',
        actorAgentId: w.workerId,
        actorSessionId: finishedBy,
      });
    }
    return id;
  };

  const setLenses = async (card: number): Promise<void> => {
    const version = (await cardOf(card)).version;
    const patched = await h.api(w.user, 'PATCH', `/api/v1/tasks/${card}`, {
      version,
      verifyLenses: ['code'],
    });
    expect(patched.status).toBe(200);
  };

  test("Medium: the owner setting lenses on a card with no worker session runs the verifier under the hub, and a pass finishes the card (bug: the owner's lens field ending the round at once with no verdict and blocking the card, because the round had no session to be a child of)", async () => {
    const card = await needsReviewCard('Stuck, no lead');
    await setLenses(card);
    const [verifier] = await verifierRuns(card, 1);
    if (verifier === undefined) throw new Error('one verifier');
    const [row] = await TaskVerification.findAll({ where: { taskId: card } });
    expect(row?.leadSessionId).toBeNull();
    expect((await Session.findByPk(verifier.sessionId))?.parentSessionId).toBeNull();
    await toolsOf(verifier)('submit_verdict', { taskId: card, verdict: 'pass', findings: [] });
    expect((await cardOf(card)).status).toBe('done');
  });

  test('Medium: ending Pause all starts a verifier launch it was holding, with no sweep (bug: ending Pause all with no held message and no run to close changed no count, so a verifier launch it was holding waited for a 30 s timer. The end of the hold is the event)', async () => {
    const card = await needsReviewCard('Held by Pause all');
    holdAllDeliveries(w.user);
    await setLenses(card);
    const row = await until(
      async () => (await TaskVerification.findOne({ where: { taskId: card } })) ?? undefined,
    );
    await Bun.sleep(100);
    expect(await Session.count({ where: { id: row.sessionId } })).toBe(0);
    resumeAllDeliveries(w.user);
    await until(async () =>
      (await Session.count({ where: { id: row.sessionId } })) > 0 ? true : undefined,
    );
  });

  test("Medium: the owner setting lenses on a card a session accepted makes that session the verifier's lead (bug: the round's lead taken only from the finishing move's session, so a round the owner started got the hub as lead although a session had finished the card)", async () => {
    const accepting = await startOwn(w.workerId, 'GATE nl-w finished it');
    const card = await needsReviewCard('Stuck, finished by a session', accepting.sessionId);
    await setLenses(card);
    const [verifier] = await verifierRuns(card, 1);
    if (verifier === undefined) throw new Error('one verifier');
    const [row] = await TaskVerification.findAll({ where: { taskId: card } });
    expect(row?.leadSessionId).toBe(accepting.sessionId);
    expect((await Session.findByPk(verifier.sessionId))?.parentSessionId).toBe(accepting.sessionId);
  });
});

describe('a new card decides its lenses', () => {
  test('create_task refuses no decision; none needs a reason and stands alone; the reason is on the card history', async () => {
    const lead = await startOwn(w.leadId, 'GATE nc-l lead');
    const call = toolsOf(lead);
    const made = (text: string): number => Number(/#(\d+)/.exec(text)?.[1]);

    const missing = await call('create_task', { title: 'No decision' });
    expect(missing).toContain('A card needs verifyLenses');
    expect(missing).toContain('Valid lenses: code, reader, security, test');
    expect(await call('create_task', { title: 'Empty', verifyLenses: [] })).toContain(
      'A card needs verifyLenses',
    );
    expect(await call('create_task', { title: 'Bare none', verifyLenses: ['none'] })).toContain(
      'needs verifyNoneReason',
    );
    expect(
      await call('create_task', {
        title: 'Mixed',
        verifyLenses: ['none', 'code'],
        verifyNoneReason: 'x',
      }),
    ).toContain('cannot be combined');
    expect(
      await call('create_task', { title: 'Stray', verifyLenses: ['code'], verifyNoneReason: 'x' }),
    ).toContain('goes only with');
    expect(
      await Task.count({ where: { userId: w.user, title: ['No decision', 'Bare none'] } }),
    ).toBe(0);

    const none = made(
      await call('create_task', {
        title: 'A measurement',
        verifyLenses: ['none'],
        verifyNoneReason: 'a measurement, nothing to review',
      }),
    );
    expect((await cardOf(none)).verifyLenses).toEqual(['none']);
    const { default: TaskEvent } = await import('../database/models/TaskEvent');
    const [created] = await TaskEvent.findAll({ where: { taskId: none } });
    expect(created?.note).toBe('No verification: a measurement, nothing to review');

    const lensed = made(
      await call('create_task', { title: 'Reviewed', verifyLenses: ['code', 'security'] }),
    );
    expect((await cardOf(lensed)).verifyLenses).toEqual(['code', 'security']);
  });
});

describe('verification on finish', () => {
  test("Medium: every verifier passing moves the card to done (bug: a finish with verifiers going straight to done, the verifiers not launched, or seeing the worker's run instead of the card and its claims; all passing not moving the card to done; verifier sessions had no parent, so the lead's agent tree never listed them and no hold from above reached them (Chief, 2026-12-11))", async () => {
    const card = await queuedCard('All pass', { verifyLenses: ['security', 'code'] });
    const { lead } = await finishedBy('ap', card);
    expect((await cardOf(card)).status).toBe('needsReview');
    const verifiers = await verifierRuns(card, 2);
    const tree = (await h.api(w.user, 'GET', `/api/v1/sessions/${lead.sessionId}/tree`))
      .json as Array<{
      id: string;
      parentSessionId: string | null;
      hubVerifier: { lens: string } | null;
    }>;
    const rows = await TaskVerification.findAll({ where: { taskId: card } });
    expect(
      tree
        .filter((entry) => entry.hubVerifier !== null)
        .map((entry) => [entry.id, entry.parentSessionId, entry.hubVerifier?.lens])
        .sort(),
    ).toEqual(rows.map((row) => [row.sessionId, lead.sessionId, row.lens]).sort());
    expect(verifiers.map((run) => run.prompt.includes('server/test/x.test.ts: 3 pass'))).toEqual([
      true,
      true,
    ]);
    expect(verifiers.some((run) => run.prompt.includes('GATE'))).toBe(false);
    for (const run of verifiers) {
      expect(
        await toolsOf(run)('submit_verdict', { taskId: card, verdict: 'pass', findings: [] }),
      ).toContain('Verdict recorded');
    }
    const done = await cardOf(card);
    expect(done.status).toBe('done');
    // no report from a verifier reaches its lead: the hub collects the verdict
    for (const run of verifiers) release(`V:${run.sessionId}`);
    await until(() => (verifiers.every((run) => run.finished) ? true : undefined));
    expect(lead.sent.some((text) => text.includes('done: You are verifying'))).toBe(false);
  });

  const control = async (sessionId: string, verb: 'stop' | 'kill' | 'resume'): Promise<void> => {
    const answer = await h.api(w.user, 'POST', `/api/v1/agent-controls/${sessionId}/${verb}`);
    expect(answer.status).toBe(200);
  };

  const withLimit = async (limit: number, work: () => Promise<void>): Promise<void> => {
    await until(() => (runningCount(w.user) === 0 ? true : undefined));
    const { maxRunningSessions } = await hubSettings();
    await updateHubSettings({ maxRunningSessions: limit });
    try {
      await work();
    } finally {
      await updateHubSettings({ maxRunningSessions });
    }
  };

  const queuedRow = async (card: number): Promise<InstanceType<typeof TaskVerification>> =>
    until(async () => (await TaskVerification.findOne({ where: { taskId: card } })) ?? undefined);

  const hasSession = async (sessionId: string): Promise<boolean> =>
    (await Session.count({ where: { id: sessionId } })) > 0;

  test('High: a verifier waits for a free place under the running-agents limit, then starts and lands its verdict (bug: verifier sessions ignored the hub-wide running-agents limit, and the first fix refused a launch at the limit, which blocked the card for its lead on every busy moment)', async () =>
    withLimit(2, async () => {
      const card = await queuedCard('Capped verifiers', { verifyLenses: ['security'] });
      const { lead, worker } = await finishedBy('cp', card);
      const row = await queuedRow(card);
      expect([row.leadSessionId, row.launchText === null]).toEqual([lead.sessionId, false]);
      await Bun.sleep(100);
      expect(await hasSession(row.sessionId)).toBe(false);
      expect((await cardOf(card)).status).toBe('needsReview');
      expect((await TaskVerification.findByPk(row.id))?.verdict).toBeNull();
      release('cp-w');
      await until(() => (worker.finished ? true : undefined));
      const [verifier] = await verifierRuns(card, 1);
      if (verifier === undefined) throw new Error('one verifier');
      expect(
        await toolsOf(verifier)('submit_verdict', { taskId: card, verdict: 'pass', findings: [] }),
      ).toContain('Verdict recorded');
      expect((await cardOf(card)).status).toBe('done');
    }));

  test('Medium: a waiting verifier is started by a sweep pass that reads only the database (bug: a waiting launch kept only in memory, lost by a hub restart, so its card waited on a verifier nothing would ever start. The queue is the database row: a pass after the restart (the boot and periodic sweep, with no run opening or closing) starts it)', async () =>
    withLimit(2, async () => {
      const card = await queuedCard('Swept verifiers', { verifyLenses: ['security'] });
      await finishedBy('sw', card);
      const row = await queuedRow(card);
      expect(await hasSession(row.sessionId)).toBe(false);
      await updateHubSettings({ maxRunningSessions: 20 });
      await requestVerifierStarts(w.user);
      expect(await hasSession(row.sessionId)).toBe(true);
    }));

  test('Medium: raising the running-agents limit starts a waiting verifier with no sweep and no run closing (bug: a waiting verifier launch whose only wake was a 30 s timer when the owner raised the running-agents limit. The write to the hub settings now starts it; nothing here calls a sweep)', async () =>
    withLimit(2, async () => {
      const card = await queuedCard('Raised limit', { verifyLenses: ['security'] });
      await finishedBy('rl', card);
      const row = await queuedRow(card);
      expect(await hasSession(row.sessionId)).toBe(false);
      await updateHubSettings({ maxRunningSessions: 20 });
      await until(async () => ((await hasSession(row.sessionId)) ? true : undefined));
    }));

  test('Medium: a limit raised while the first start pass is still running starts the waiting verifier (bug: a settings write that landed while the first start pass of a queued launch was still running woke nobody, because the user was recorded as having a waiting launch only after that pass; the launch then waited for an unrelated run to open or close. The pass is held here right after it read the old limit, the limit is raised, and only then does the pass finish)', async () =>
    withLimit(2, async () => {
      const card = await queuedCard('Raised during the pass', { verifyLenses: ['security'] });
      const read = Promise.withResolvers<undefined>();
      const letPassFinish = Promise.withResolvers<undefined>();
      let holdNextRead = false;
      const realRead = hubSettingsModule.hubSettings;
      const spy = spyOn(hubSettingsModule, 'hubSettings').mockImplementation(async () => {
        const settings = await realRead();
        if (holdNextRead && (await TaskVerification.count({ where: { taskId: card } })) > 0) {
          holdNextRead = false;
          read.resolve(undefined);
          await letPassFinish.promise;
        }
        return settings;
      });
      try {
        await finishedBy('rp', card, undefined, () => {
          holdNextRead = true;
        });
        const row = await queuedRow(card);
        await read.promise;
        await updateHubSettings({ maxRunningSessions: 20 });
        letPassFinish.resolve(undefined);
        const started = await Promise.race([
          until(async () => ((await hasSession(row.sessionId)) ? true : undefined)),
          Bun.sleep(5000).then(() => false),
        ]);
        expect(started).toBe(true);
      } finally {
        letPassFinish.resolve(undefined);
        spy.mockRestore();
      }
    }));

  test("Medium: a Stop on a running verifier holds it, and Resume lets it finish the round (bug: Pause, Stop and Kill did not reach the card's verifiers, and a held verifier recorded as ending without a verdict at once, so Resume could never finish the round. The owner's per-session buttons now act on one session (Chief, card #3801): the verifier's own Stop holds it, and a Stop on the lead leaves a running verifier going (Chief, 2026-12-11))", async () => {
    const card = await queuedCard('Stop on the verifier', { verifyLenses: ['security'] });
    await finishedBy('sv', card);
    const [verifier] = await verifierRuns(card, 1);
    if (verifier === undefined) throw new Error('one verifier');
    await control(verifier.sessionId, 'stop');
    await until(() => (verifier.finished ? true : undefined));
    const view = (await h.api(w.user, 'GET', `/api/v1/sessions/${verifier.sessionId}`)).json;
    expect(view.pause).toBe('paused');
    expect((await TaskVerification.findOne({ where: { taskId: card } }))?.verdict).toBeNull();
    expect((await cardOf(card)).status).toBe('needsReview');
    await control(verifier.sessionId, 'resume');
    const resumed = await until(() => runsOf(verifier.sessionId)[1]);
    expect(
      await toolsOf(resumed)('submit_verdict', { taskId: card, verdict: 'pass', findings: [] }),
    ).toContain('Verdict recorded');
    expect((await cardOf(card)).status).toBe('done');
  });

  test('a Stop on the lead leaves its running verifier going, and its verdict still lands', async () => {
    const card = await queuedCard('Stop on the lead', { verifyLenses: ['security'] });
    const { lead } = await finishedBy('sl', card);
    const [verifier] = await verifierRuns(card, 1);
    if (verifier === undefined) throw new Error('one verifier');
    await control(lead.sessionId, 'stop');
    await Bun.sleep(100);
    expect(verifier.finished).toBe(false);
    const view = (await h.api(w.user, 'GET', `/api/v1/sessions/${verifier.sessionId}`)).json;
    expect(view.pause).toBe('none');
    expect(
      await toolsOf(verifier)('submit_verdict', { taskId: card, verdict: 'pass', findings: [] }),
    ).toContain('Verdict recorded');
    expect((await cardOf(card)).status).toBe('done');
  });

  // A launch still waiting under the running-agents limit took its own path and started under a Stop
  // of its lead, so the hold did not reach a verifier not yet started: it waits for the lead's Resume.
  test("a verifier launch still waiting for a free place waits for its lead's Resume after a Stop", async () =>
    withLimit(2, async () => {
      const card = await queuedCard('Stop with a waiting launch', { verifyLenses: ['security'] });
      const { lead, worker } = await finishedBy('sw-wait', card);
      const row = await queuedRow(card);
      await control(lead.sessionId, 'stop');
      release('sw-wait-w');
      await until(() => (worker.finished ? true : undefined));
      await Bun.sleep(100);
      expect(await hasSession(row.sessionId)).toBe(false);
      expect((await TaskVerification.findOne({ where: { taskId: card } }))?.verdict).toBeNull();
      await control(lead.sessionId, 'resume');
      const [verifier] = await verifierRuns(card, 1);
      if (verifier === undefined) throw new Error('one verifier run after Resume');
      expect(
        await toolsOf(verifier)('submit_verdict', { taskId: card, verdict: 'pass', findings: [] }),
      ).toContain('Verdict recorded');
      expect((await cardOf(card)).status).toBe('done');
    }));

  test('Medium: a Kill of a running verifier ends it and leaves the card blocked on the lead (bug: a killed verifier left its card in needsReview for good. A launch still waiting under the limit outlived a Kill of its lead, so the card waited for a verifier nothing would ever start (Chief, 2026-12-11))', async () => {
    const card = await queuedCard('Kill the verifier', { verifyLenses: ['security'] });
    await finishedBy('kv', card);
    const [verifier] = await verifierRuns(card, 1);
    if (verifier === undefined) throw new Error('one verifier');
    await control(verifier.sessionId, 'kill');
    const blocked = await until(async () => {
      const found = await Task.findByPk(card);
      return found?.status === 'blocked' ? found : undefined;
    });
    expect(blocked.blockedBy).toBe('lead');
    expect((await TaskVerification.findOne({ where: { taskId: card } }))?.verdict).toBe('none');
  });

  test('a Kill of the lead ends its verifier launch still waiting for a free place and leaves the card blocked on the lead', async () =>
    withLimit(2, async () => {
      const card = await queuedCard('Kill with a waiting launch', { verifyLenses: ['security'] });
      const { lead } = await finishedBy('kw-wait', card);
      const row = await queuedRow(card);
      await control(lead.sessionId, 'kill');
      const blocked = await until(async () => {
        const found = await Task.findByPk(card);
        return found?.status === 'blocked' ? found : undefined;
      });
      expect(blocked.blockedBy).toBe('lead');
      expect((await TaskVerification.findOne({ where: { taskId: card } }))?.verdict).toBe('none');
      expect(await hasSession(row.sessionId)).toBe(false);
    }));

  test("High: a lead's pause, resume and kill reach the verifier of its card, and no other lead's (bug: leads lost their org lines to the fixers, so a lead's pause_agent, stop_agent, kill_agent and resume_agent on its card's verifier were refused as \"No such session\")", async () => {
    const card = await queuedCard('Lead holds', { verifyLenses: ['security'] });
    const other = await queuedCard('Another lead', { verifyLenses: ['security'] });
    const { lead } = await finishedBy('lh', card);
    await finishedBy('lo', other);
    const [mine] = await verifierRuns(card, 1);
    const [theirs] = await verifierRuns(other, 1);
    if (mine === undefined || theirs === undefined) throw new Error('one verifier each');
    const call = toolsOf(lead);
    expect(await call('pause_agent', { sessionId: mine.sessionId })).not.toContain(
      'No such session',
    );
    const held = (await h.api(w.user, 'GET', `/api/v1/sessions/${mine.sessionId}`)).json;
    expect(held.pause).not.toBe('none');
    expect(await call('resume_agent', { sessionId: mine.sessionId })).not.toContain(
      'No such session',
    );
    expect(await call('pause_agent', { sessionId: theirs.sessionId })).toContain('No such session');
    expect(await call('kill_agent', { sessionId: theirs.sessionId })).toContain('No such session');
    expect(await call('kill_agent', { sessionId: mine.sessionId })).not.toContain(
      'No such session',
    );
    const blocked = await until(async () => {
      const row = await Task.findByPk(card);
      return row?.status === 'blocked' ? row : undefined;
    });
    expect(blocked.blockedBy).toBe('lead');
  });

  test('Medium: a fail sends the card to its leader with every finding (bug: a failing verifier letting the card through, its findings not reaching the leader, or a verifier that ended without a verdict holding the round open forever)', async () => {
    const card = await queuedCard('One fails', { verifyLenses: ['security', 'code'] });
    const { lead } = await finishedBy('of', card);
    const [first, second] = await verifierRuns(card, 2);
    if (first === undefined || second === undefined) throw new Error('two verifiers');
    await toolsOf(first)('submit_verdict', {
      taskId: card,
      verdict: 'fail',
      findings: ['the test file does not exist'],
    });
    // the other ends its turn with no verdict
    release(`V:${second.sessionId}`);
    const blocked = await until(async () => {
      const row = await Task.findByPk(card);
      return row?.status === 'blocked' ? row : undefined;
    });
    expect(blocked.blockedBy).toBe('lead');
    expect(blocked.failedVerifications).toBe(1);
    const woke = await until(() => lead.sent.find((text) => text.includes('Verification failed')));
    expect(woke).toContain('the test file does not exist');
    expect(woke).toContain('ended without a verdict');
  });

  test('Medium: a lens-none card finished to needsReview lands on done at once, and a lensed one still waits for its verifiers (bug: a worker finishing a lens-none card with needsReview left it there for good, as no verifier round starts for it and nothing else moves it (card #3851))', async () => {
    const none = await queuedCard('Finish none', { verifyLenses: ['none'] });
    await finishedBy('fn', none, undefined, undefined, 'needsReview');
    expect((await cardOf(none)).status).toBe('done');
    expect(await TaskVerification.count({ where: { taskId: none } })).toBe(0);
    const events = await TaskEvent.findAll({ where: { taskId: none }, order: [['id', 'ASC']] });
    expect(events.at(-1)?.toStatus).toBe('done');
    expect(events.at(-1)?.note).toContain('Verify lens none');

    const lensed = await queuedCard('Finish lensed', { verifyLenses: ['code'] });
    await finishedBy('fl', lensed, undefined, undefined, 'needsReview');
    expect((await cardOf(lensed)).status).toBe('needsReview');
    await verifierRuns(lensed, 1);
  });

  test('lenses no allowed agent carries leave the card with its leader', async () => {
    const card = await queuedCard('No match', { verifyLenses: ['perf'] });
    await finishedBy('nm', card);
    expect((await cardOf(card)).status).toBe('done');
    expect(await TaskVerification.count({ where: { taskId: card } })).toBe(0);
  });

  test('a card with done criteria and no lenses is verified under test and code', async () => {
    const card = await queuedCard('No lenses');
    await finishedBy('df', card);
    expect((await cardOf(card)).status).toBe('needsReview');
    const rows = await TaskVerification.findAll({ where: { taskId: card } });
    expect(rows.map((row) => row.lens).sort()).toEqual(['code', 'test']);
    await verifierRuns(card, 2);
  });

  test("High: submit_verdict is refused from a session not launched for the card (bug: any session holding the tool (a verifier agent's other session) able to settle a card it was not launched to check)", async () => {
    const card = await queuedCard('Guarded', { verifyLenses: ['security'] });
    await finishedBy('gd', card);
    await verifierRuns(card, 1);
    const own = await startOwn(w.secId, 'GATE gd-own check something');
    expect(
      await toolsOf(own)('submit_verdict', { taskId: card, verdict: 'pass', findings: [] }),
    ).toContain(`Only a verifier session the hub launched for card #${card}`);
    expect((await cardOf(card)).status).toBe('needsReview');
  });

  test('High: a verifier session reads its own card and the checks, and no other card (bug: a verifier session answered "Card not found" for the card it was launched to check, so claims citing its history went unchecked, and had no way to read the pull request\'s checks; and (fixer round 1) the reads granted per agent, widening the lens agent\'s normal sessions)', async () => {
    const card = await queuedCard('Reader checks', { verifyLenses: ['reader'] });
    const other = await queuedCard('Not for the reader');
    await finishedBy('rd', card);
    const [verifier] = await verifierRuns(card, 1);
    if (verifier === undefined) throw new Error('one verifier');
    const call = toolsOf(verifier);
    const own = await call('read_task', { id: card });
    expect(own).toContain('server/test/x.test.ts: 3 pass');
    expect(own).toContain('needsReview');
    expect(own).toMatch(/History:[\s\S]*verif/i);
    expect(await call('read_task', { id: other })).toContain('Card not found');
    const names = (verifier.options.hubTools?.tools ?? []).map((tool) => tool.name);
    for (const read of ['read_task', 'pr_checks', 'ci_logs', 'submit_verdict']) {
      expect(names).toContain(read);
    }
    const writes = [
      'accept_task',
      'move_task',
      'update_task',
      'create_task',
      'git_commit',
      'git_push',
      'pr_create',
      'pr_comment',
      'pr_merge',
      'ci_rerun_failed',
      'workflow_dispatch',
    ];
    expect(names.filter((name) => writes.includes(name))).toEqual([]);
    // the same agent in a session the hub did not launch is served none of the verifier's reads
    // (the lens widens no normal session)
    const unlaunched = await startOwn(w.readerId, 'GATE rd-own check something');
    const ownNames = (unlaunched.options.hubTools?.tools ?? []).map((tool) => tool.name);
    for (const read of ['read_task', 'pr_checks', 'ci_logs']) expect(ownNames).not.toContain(read);
  });

  test("High: the third fail stops send-back, and escalation climbs to the owner (bug: the third fail still letting the leader send the card back; an escalation not reaching the leader's own lead, or stopping short of the owner at the top of the chain)", async () => {
    const card = await queuedCard('Third fail', {
      verifyLenses: ['security'],
      failedVerifications: 2,
    });
    const boss = await startOwn(w.bossId, 'GATE tf-b boss');
    const { lead } = await finishedBy('tf', card, boss);
    const [verifier] = await verifierRuns(card, 1);
    if (verifier === undefined) throw new Error('one verifier');
    await toolsOf(verifier)('submit_verdict', {
      taskId: card,
      verdict: 'fail',
      findings: ['still broken'],
    });
    const blocked = await until(async () => {
      const row = await Task.findByPk(card);
      return row?.status === 'blocked' ? row : undefined;
    });
    expect(blocked.failedVerifications).toBe(3);
    const leadCall = toolsOf(lead);
    expect(await leadCall('move_task', { id: card, to: 'queued' })).toContain(
      'not sent back to the worker',
    );
    expect(
      await leadCall('move_task', {
        id: card,
        to: 'blocked',
        escalate: true,
        reason: 'I cannot fix the auth check',
      }),
    ).toContain('blocked on your lead');
    const withLead = await cardOf(card);
    expect([withLead.assignedAgentId, withLead.blockedBy]).toEqual([w.leadId, 'lead']);
    await until(() => boss.sent.find((text) => text.includes('I cannot fix the auth check')));
    expect(
      await toolsOf(boss)('move_task', {
        id: card,
        to: 'blocked',
        escalate: true,
        reason: 'Drop the auth check from this card and file it anew',
      }),
    ).toContain('waits on the owner');
    expect((await cardOf(card)).blockedBy).toBe('owner');
  });
});

describe('the verification round follows each definition', () => {
  const setVerifiers = async (agentIds: Array<number>): Promise<void> => {
    const saved = await h.api(w.user, 'PUT', '/api/v1/org/verifiers', {
      verifierAgentIds: agentIds,
    });
    expect(saved.status).toBe(200);
  };

  const rowsOf = async (
    card: number,
    count: number,
  ): Promise<Array<InstanceType<typeof TaskVerification>>> =>
    until(async () => {
      const found = await TaskVerification.findAll({
        where: { taskId: card },
        order: [['id', 'ASC']],
      });
      return found.length >= count ? found : undefined;
    });

  test("Medium: a fixing definition takes the worker's worktree one at a time, a reviewing one gets none, and the worker gets it back when the round settles (bug: a verifier given no worktree and so unable to commit a fix; a reviewer-only definition given the worker's worktree; two fixers running in one worktree at once; the worktree taken from a fixer still mid-turn at settle, so the worker and the fixer write at once; the worktree left with a verifier after its run, so the worker's next send-back finds it gone)", async () => {
    const [fixerA, fixerB] = w.fixerIds;
    if (fixerA === undefined || fixerB === undefined) throw new Error('two fixers');
    await setVerifiers([fixerA, fixerB, w.codeId]);
    try {
      const card = await queuedCard('Fixers', { verifyLenses: ['code'] });
      const lead = await startOwn(w.leadId, 'GATE fx-l lead');
      const worker = await dispatchFrom(lead, w.workerId, 'fx-w');
      const { createWorktree } = await import('../modules/worktrees/lifecycle');
      const { repoProjectOf } = await import('../modules/worktrees/project');
      const { default: Worktree } = await import('../database/models/Worktree');
      const worktree = await createWorktree({
        userId: w.user,
        sessionId: worker.sessionId,
        project: await repoProjectOf(w.user, w.project),
        branch: 'feat/fixers',
        base: undefined,
      });
      await toolsOf(worker)('accept_task', { id: card });
      await toolsOf(worker)('move_task', { id: card, to: 'done', claims: CLAIMS });
      release('fx-w');

      const rows = await rowsOf(card, 3);
      const reviewerRow = rows.find((row) => row.agentId === w.codeId);
      const fixerRows = rows.filter((row) => row.agentId !== w.codeId);
      if (reviewerRow === undefined) throw new Error('a reviewer row');
      const reviewer = await until(() => runsOf(reviewerRow.sessionId)[0]);
      expect(reviewer.prompt).toContain('branch feat/fixers');
      expect(reviewer.options.cwd).not.toBe(worktree.path);
      const first = await until(() => {
        const started = fixerRows.flatMap((row) => runsOf(row.sessionId));
        return started[0];
      });
      expect(first.options.cwd).toBe(worktree.path);
      expect((await Worktree.findByPk(worktree.id))?.sessionId).toBe(first.sessionId);
      const secondRow = fixerRows.find((row) => row.sessionId !== first.sessionId);
      if (secondRow === undefined) throw new Error('a second fixer row');
      await requestVerifierStarts(w.user);
      expect(runsOf(secondRow.sessionId)).toEqual([]);

      await toolsOf(first)('submit_verdict', { taskId: card, verdict: 'pass', findings: [] });
      release(`V:${first.sessionId}`);
      const second = await until(() => runsOf(secondRow.sessionId)[0]);
      expect(second.options.cwd).toBe(worktree.path);
      expect((await Worktree.findByPk(worktree.id))?.sessionId).toBe(second.sessionId);

      await toolsOf(second)('submit_verdict', { taskId: card, verdict: 'pass', findings: [] });
      await toolsOf(reviewer)('submit_verdict', { taskId: card, verdict: 'pass', findings: [] });
      expect((await cardOf(card)).status).toBe('done');
      for (let poll = 0; poll < 40; poll += 1) {
        await requestVerifierStarts(w.user);
        expect((await Worktree.findByPk(worktree.id))?.sessionId).toBe(second.sessionId);
        await Bun.sleep(5);
      }
      release(`V:${second.sessionId}`);
      await until(async () =>
        (await Worktree.findByPk(worktree.id))?.sessionId === worker.sessionId ? true : undefined,
      );
    } finally {
      await setVerifiers([w.secId, w.codeId, w.testerId, w.readerId]);
    }
  });

  test("Medium: a settled round whose worktree a verifier still holds is handed back to the worker with no settle event (bug: the hand-back kept only in memory, so a hub restart between a round settling and its fixer's run ending left the worktree with the verifier session and the worker without its branch. Nothing here fires the settle event: the stored round and holder alone must do it)", async () => {
    const [fixer] = w.fixerIds;
    if (fixer === undefined) throw new Error('a fixer');
    const worker = await startOwn(w.workerId, 'GATE rs-w work');
    const workerSession = await Session.findByPk(worker.sessionId);
    if (workerSession === null) throw new Error('the worker session');
    const { createWorktree } = await import('../modules/worktrees/lifecycle');
    const { repoProjectOf } = await import('../modules/worktrees/project');
    const { default: Worktree } = await import('../database/models/Worktree');
    const worktree = await createWorktree({
      userId: w.user,
      sessionId: worker.sessionId,
      project: await repoProjectOf(w.user, w.project),
      branch: 'feat/restart',
      base: undefined,
    });
    const card = await queuedCard('Restarted', { verifyLenses: ['code'] });
    await Task.update({ status: 'needsReview' }, { where: { id: card } });
    await TaskEvent.create({
      taskId: card,
      userId: w.user,
      fromStatus: 'inProgress',
      toStatus: 'needsReview',
      actorKind: 'agent',
      actorAgentId: w.workerId,
      actorSessionId: worker.sessionId,
    });
    const fixerSession = crypto.randomUUID();
    await Session.create({
      id: fixerSession,
      accountId: workerSession.accountId,
      userId: w.user,
      agentId: fixer,
      projectId: w.project,
    });
    await TaskVerification.create({
      userId: w.user,
      taskId: card,
      round: 1,
      agentId: fixer,
      lens: 'code',
      sessionId: fixerSession,
      verdict: 'pass',
      worktreeBranch: 'feat/restart',
    });
    await Worktree.update({ sessionId: fixerSession }, { where: { id: worktree.id } });

    await requestVerifierStarts(w.user);
    expect((await Worktree.findByPk(worktree.id))?.sessionId).toBe(worker.sessionId);
  });

  test("Medium: a second card's verifier on a shared branch takes the worktree its first card's settled verifier still holds, though the hand-back to the worker runs in the middle of its start (bug: the holder looked up, then the hand-back moved the worktree to the worker before the handover check, which refused with \"session <first card's verifier> has no worktree\" and ended the round without a verdict (card #4754))", async () => {
    const [fixer] = w.fixerIds;
    if (fixer === undefined) throw new Error('a fixer');
    const worker = await startOwn(w.workerId, 'GATE sb-w work');
    const workerSession = await Session.findByPk(worker.sessionId);
    if (workerSession === null) throw new Error('the worker session');
    const { createWorktree } = await import('../modules/worktrees/lifecycle');
    const { repoProjectOf } = await import('../modules/worktrees/project');
    const { default: Worktree } = await import('../database/models/Worktree');
    const worktree = await createWorktree({
      userId: w.user,
      sessionId: worker.sessionId,
      project: await repoProjectOf(w.user, w.project),
      branch: 'feat/shared-branch',
      base: undefined,
    });
    const workerFinished = async (card: number): Promise<void> => {
      await Task.update({ status: 'needsReview' }, { where: { id: card } });
      await TaskEvent.create({
        taskId: card,
        userId: w.user,
        fromStatus: 'inProgress',
        toStatus: 'needsReview',
        actorKind: 'agent',
        actorAgentId: w.workerId,
        actorSessionId: worker.sessionId,
      });
    };
    const firstCard = await queuedCard('Shared branch, first', { verifyLenses: ['code'] });
    await workerFinished(firstCard);
    const firstVerifier = crypto.randomUUID();
    await Session.create({
      id: firstVerifier,
      accountId: workerSession.accountId,
      userId: w.user,
      agentId: fixer,
      projectId: w.project,
    });
    await TaskVerification.create({
      userId: w.user,
      taskId: firstCard,
      round: 1,
      agentId: fixer,
      lens: 'code',
      sessionId: firstVerifier,
      verdict: 'pass',
      worktreeBranch: 'feat/shared-branch',
    });
    await Worktree.update({ sessionId: firstVerifier }, { where: { id: worktree.id } });
    const secondCard = await queuedCard('Shared branch, second', { verifyLenses: ['code'] });
    await workerFinished(secondCard);
    const secondVerifier = crypto.randomUUID();
    await TaskVerification.create({
      userId: w.user,
      taskId: secondCard,
      round: 1,
      agentId: fixer,
      lens: 'code',
      sessionId: secondVerifier,
      launchText: `${VERIFYING} #${secondCard} on branch feat/shared-branch`,
      worktreeBranch: 'feat/shared-branch',
    });

    const realIsIdle = handBacksModule.sessionIsIdle;
    let handBackStarted = false;
    const idle = spyOn(handBacksModule, 'sessionIsIdle').mockImplementation((sessionId) => {
      const answer = realIsIdle(sessionId);
      if (sessionId === firstVerifier && !handBackStarted) {
        handBackStarted = true;
        handBacksModule.drainHandBacks().catch(() => undefined);
      }
      return answer;
    });
    try {
      await requestVerifierStarts(w.user);
      const outcome = await until(async () => {
        const started = runsOf(secondVerifier)[0];
        if (started !== undefined) return { started, findings: [] };
        const ended = await TaskVerification.findOne({
          where: { sessionId: secondVerifier, verdict: 'none' },
        });
        return ended === null ? undefined : { started: undefined, findings: ended.findings };
      });
      expect(outcome.findings).toEqual([]);
      expect(handBackStarted).toBe(true);
      expect(outcome.started?.options.cwd).toBe(worktree.path);
      expect((await Worktree.findByPk(worktree.id))?.sessionId).toBe(secondVerifier);
    } finally {
      idle.mockRestore();
    }
  });

  test('High: a hand-back to a worker that already holds a live worktree writes nothing and logs no error, then happens once the worker is free (bug: a settled round whose verifier holds a worktree while its worker already holds another live one retried the write the unique worktrees_session_live_key index refuses on every trigger (30-46 error logs a minute live), and never ended in a defined state)', async () => {
    const [fixer] = w.fixerIds;
    if (fixer === undefined) throw new Error('a fixer');
    const worker = await startOwn(w.workerId, 'GATE hc-w work');
    const workerSession = await Session.findByPk(worker.sessionId);
    if (workerSession === null) throw new Error('the worker session');
    const { createWorktree } = await import('../modules/worktrees/lifecycle');
    const { repoProjectOf } = await import('../modules/worktrees/project');
    const { default: Worktree } = await import('../database/models/Worktree');
    const project = await repoProjectOf(w.user, w.project);
    const workersOwn = await createWorktree({
      userId: w.user,
      sessionId: worker.sessionId,
      project,
      branch: 'feat/hc-workers-own',
      base: undefined,
    });
    const fixerSession = crypto.randomUUID();
    await Session.create({
      id: fixerSession,
      accountId: workerSession.accountId,
      userId: w.user,
      agentId: fixer,
      projectId: w.project,
    });
    const held = await createWorktree({
      userId: w.user,
      sessionId: fixerSession,
      project,
      branch: 'feat/hc-held',
      base: undefined,
    });
    const card = await queuedCard('Blocked hand-back', { verifyLenses: ['code'] });
    await Task.update({ status: 'needsReview' }, { where: { id: card } });
    await TaskEvent.create({
      taskId: card,
      userId: w.user,
      fromStatus: 'inProgress',
      toStatus: 'needsReview',
      actorKind: 'agent',
      actorAgentId: w.workerId,
      actorSessionId: worker.sessionId,
    });
    await TaskVerification.create({
      userId: w.user,
      taskId: card,
      round: 1,
      agentId: fixer,
      lens: 'code',
      sessionId: fixerSession,
      verdict: 'pass',
      worktreeBranch: 'feat/hc-held',
    });

    const errors = spyOn(console, 'error').mockImplementation(() => undefined);
    const warnings = spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      for (let trigger = 0; trigger < 3; trigger += 1) await requestVerifierStarts(w.user);
      expect(errors).not.toHaveBeenCalled();
      expect(warnings).toHaveBeenCalledTimes(1);
      expect((await Worktree.findByPk(held.id))?.sessionId).toBe(fixerSession);
      expect((await Worktree.findByPk(workersOwn.id))?.sessionId).toBe(worker.sessionId);

      await Worktree.update(
        { status: 'removed', removedAt: new Date() },
        { where: { id: workersOwn.id } },
      );
      await requestVerifierStarts(w.user);
      expect((await Worktree.findByPk(held.id))?.sessionId).toBe(worker.sessionId);
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
      warnings.mockRestore();
    }
  });

  test('Medium: the first message holds the card, the exit test and the claims, and tells the verifier to follow its definition (bug: steering text in the launch ("Do not fix anything") overriding a definition that fixes; the card\'s exit test, claims or branch missing from the first message)', async () => {
    const card = await queuedCard('Brief', { verifyLenses: ['code'] });
    await finishedBy('br', card);
    const [verifier] = await verifierRuns(card, 1);
    if (verifier === undefined) throw new Error('one verifier');
    expect(verifier.prompt).toContain(`You are verifying card #${card} "Brief"`);
    expect(verifier.prompt).toContain('Check every criterion as your agent definition directs.');
    expect(verifier.prompt).toContain('Exit test:\nbun run test passes');
    expect(verifier.prompt).toContain('Evidence: server/test/x.test.ts: 3 pass');
    expect(verifier.prompt).not.toContain('Do not fix');
  });
});

describe("a project's verification round limit", () => {
  const failOnce = async (
    gate: string,
    failedBefore: number,
  ): Promise<{ card: number; lead: Run }> => {
    const card = await queuedCard(`Limit ${gate}`, {
      verifyLenses: ['security'],
      failedVerifications: failedBefore,
    });
    const { lead } = await finishedBy(gate, card);
    const [verifier] = await verifierRuns(card, 1);
    if (verifier === undefined) throw new Error('one verifier');
    await toolsOf(verifier)('submit_verdict', {
      taskId: card,
      verdict: 'fail',
      findings: ['still broken'],
    });
    await until(async () => ((await Task.findByPk(card))?.status === 'blocked' ? true : undefined));
    return { card, lead };
  };

  const withLimit = async (limit: number | null, run: () => Promise<void>): Promise<void> => {
    const set = async (value: number | null): Promise<void> => {
      const saved = await h.api(w.user, 'PUT', `/api/v1/projects/${w.project}/verify-fail-limit`, {
        limit: value,
      });
      expect(saved.status).toBe(200);
    };
    await set(limit);
    try {
      await run();
    } finally {
      await set(3);
    }
  };

  test('Medium: a limit of 2 stops send-back at the second fail (bug: the cap still fixed at 3 whatever the project says)', async () => {
    await withLimit(2, async () => {
      const { card, lead } = await failOnce('lim2', 1);
      expect((await cardOf(card)).failedVerifications).toBe(2);
      expect(await toolsOf(lead)('move_task', { id: card, to: 'queued' })).toContain(
        'not sent back to the worker',
      );
    });
  });

  test('Medium: no limit never refuses send-back, however many rounds failed (bug: a project with no limit (Neutrino) still refused send-back after 3 fails, or the note telling the lead the project has no limit missing)', async () => {
    await withLimit(null, async () => {
      const { card, lead } = await failOnce('limnone', 5);
      expect((await cardOf(card)).failedVerifications).toBe(6);
      const event = await TaskEvent.findOne({
        where: { taskId: card, toStatus: 'blocked' },
        order: [['id', 'DESC']],
      });
      expect(event?.note).toContain('no limit');
      expect(await toolsOf(lead)('move_task', { id: card, to: 'queued' })).not.toContain(
        'not sent back to the worker',
      );
      expect((await cardOf(card)).status).toBe('queued');
    });
  });
});

describe('the spike time box', () => {
  test('Medium: wakes the accepting session once the box runs out, and nobody once the card moved on (bug: no wake when the box runs out, a wake without the fallback, or a wake for a spike that already left inProgress; a deadline kept only in memory (it is read from tasks.timeBoxAt))', async () => {
    const notes = `${predictedLine('yes')}\n${timeBoxLine(5, 'fake the data')}`;
    const [ticking, left] = [
      await queuedCard('Spike ticking', { notes }),
      await queuedCard('Spike left', { notes }),
    ];
    const worker = await startOwn(w.workerId, 'GATE tb-w spikes');
    const call = toolsOf(worker);
    await call('accept_task', { id: ticking });
    const deadline = (await cardOf(ticking)).timeBoxAt;
    if (deadline === null) throw new Error('no deadline set on accept');
    await triggers.runTriggerSweep(new Date(deadline.getTime() - 1));
    expect(worker.sent.some((text) => text.includes('time box hit'))).toBe(false);
    await triggers.runTriggerSweep(new Date(deadline.getTime() + 1));
    expect(await until(() => worker.sent.find((text) => text.includes('time box hit')))).toContain(
      'time box hit: apply the fallback: fake the data',
    );
    worker.sent.splice(0);
    await call('accept_task', { id: left });
    await call('move_task', { id: left, to: 'blocked', reason: 'waiting on data' });
    const later = new Date(Date.now() + 10 * 60_000);
    await triggers.runTriggerSweep(later);
    expect((await cardOf(left)).timeBoxAt).toBeNull();
    expect(worker.sent.some((text) => text.includes('time box hit'))).toBe(false);
    // the worker holds nothing when its run is released, so the end-of-task gate stays out of it
    await call('move_task', { id: ticking, to: 'blocked', reason: 'took the fallback' });
  });
});
