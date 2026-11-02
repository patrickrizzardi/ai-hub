import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { RunOptions, startTurn, TurnPrompt } from '../modules/claude/execute';
import type { HubToolDefinition } from '../modules/claude/tools';
import type { ToolText } from '../modules/claude/tools/contract';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * Watches and the end-of-task gate (modules/board/watches.ts, sessions/boardWake.ts, the narrowed
 * settle report in sessions/reports.ts): the real app, database, dispatch, turns and reports, with
 * the agent runner replaced by a stub (harness.ts, as in hub-tools.test.ts), each hub tool called
 * through the handler its run was given. Run with the compose stack up: see harness.ts.
 *
 * The gate is a state machine on a session's settles, High tier: four tests of its edges (asked once
 * then blocked by the hub; never asked when the status was set; a stop asks and blocks nothing and
 * starts the asks over; a pause asks and blocks nothing). The watch flow is Medium tier: one flow of
 * a lead and the worker it dispatched, through the default watch, the narrowed report, the wake-ups
 * and the report a watch wake-up spares, with the moves that must wake nobody. A dispatch with no card keeping its settle
 * report, and wait_for_agents and stop_agent taking theirs, are hub-tools.test.ts's "getting the
 * results back" flows, which run through the same narrowed path. The setup hook carries the timeout
 * every harness file's does; running-checks.md says those wait on Patrick's review.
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

// A run stays open until release(name): one whose text starts `GATE <name>`, or the next run of a
// session holdNext named.
type Ending = 'ok' | 'cancelled' | 'error';
const gates = new Map<string, (ending: Ending) => void>();
const nextHolds = new Map<string, string>();
const release = (name: string, ending: Ending = 'ok'): void => {
  gates.get(name)?.(ending);
};
const holdNext = (sessionId: string, name: string): void => {
  nextHolds.set(sessionId, name);
};

const newestText = (prompt: TurnPrompt): string =>
  typeof prompt === 'string' ? prompt : (prompt.at(-1) ?? '');

const stubRunner: typeof startTurn = (prompt, session, options, { emit }) => {
  const text = newestText(prompt);
  const run: Run = { sessionId: session.id, prompt: text, options, sent: [], finished: false };
  runs.push(run);
  const ended = Promise.withResolvers<Ending>();
  const gate = /^GATE (\S+)/.exec(text)?.[1] ?? nextHolds.get(session.id);
  nextHolds.delete(session.id);
  if (gate === undefined) ended.resolve('ok');
  else gates.set(gate, (ending) => ended.resolve(ending));
  const done = (async () => {
    await Bun.sleep(5);
    const ending = await ended.promise;
    const cancelled = ending === 'cancelled';
    const isError = ending === 'error';
    run.finished = true;
    const reply = `done: ${text.slice(0, 40)}`;
    emit({
      type: 'turnEnd',
      resultUuid: crypto.randomUUID(),
      isError,
      cancelled,
      terminalReason: null,
      undelivered: [],
      durationMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      sessionId: session.id,
    });
    return {
      blocks: [{ kind: 'answer' as const, text: reply }],
      resultUuid: crypto.randomUUID(),
      isError,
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
    };
  })();
  return {
    send: (message) => {
      if (run.finished) return null;
      run.sent.push(message);
      return crypto.randomUUID();
    },
    cancel: () => {
      ended.resolve('cancelled');
    },
    done,
  };
};

// Polls the stub's or the database's state, never a timer standing in for it.
const until = async <T>(find: () => T | undefined | Promise<T | undefined>): Promise<T> => {
  for (;;) {
    const found = await find();
    if (found !== undefined) return found;
    await Bun.sleep(2);
  }
};

type Call = (tool: string, input: Record<string, unknown>) => Promise<string>;

const toolsOf =
  (run: Run): Call =>
  async (tool, input) => {
    const definition = (run.options.hubTools?.tools ?? []).find(
      (candidate: HubToolDefinition) => candidate.name === tool,
    );
    if (definition === undefined) throw new Error(`the run has no ${tool}`);
    const result = (await definition.handler(input, {
      signal: new AbortController().signal,
    })) as ToolText;
    return result.content.map((part) => part.text).join('\n');
  };

const BOARD_TOOLS = [
  'mcp__hub__read_task',
  'mcp__hub__accept_task',
  'mcp__hub__move_task',
  'mcp__hub__create_task',
  'mcp__hub__watch',
  'mcp__hub__unwatch',
];

let h: Harness;
let Task: typeof import('../database/models/Task').default;
let TaskWatch: typeof import('../database/models/TaskWatch').default;
let TaskEvent: typeof import('../database/models/TaskEvent').default;
// every settle that made a report, with the cards held, in order (reports.ts onSettledHolding);
// registered after the app's gate, so the gate has decided by the time one lands here
const settles: Array<{ sessionId: string; held: Array<number> }> = [];

interface World {
  user: number;
  project: number;
  leadId: number;
  workerId: number;
}

let w: World;

beforeAll(async () => {
  h = await startHarness({
    runner: stubRunner,
    measureTokens: async (texts) => Promise.resolve(texts.map((text) => text.length)),
    measureToolTokens: async (tools) => Promise.resolve(tools.length),
    measureHubToolTokens: async () => Promise.resolve(1),
  });
  ({ default: Task } = await import('../database/models/Task'));
  ({ default: TaskWatch } = await import('../database/models/TaskWatch'));
  ({ default: TaskEvent } = await import('../database/models/TaskEvent'));
  const { onSettledHolding } = await import('../modules/sessions/reports');
  onSettledHolding((sessionId, held) => {
    settles.push({ sessionId, held: held.map((card) => card.id) });
  });
  const user = await h.newUser();
  await h.newAccount(user);
  const project = (await h.api(user, 'POST', '/api/v1/projects', { name: 'alpha' })).json
    .id as number;
  const agent = async (name: string): Promise<number> =>
    (
      await h.api(user, 'POST', '/api/v1/agents', {
        name,
        definition: name,
        defaultModel: 'haiku',
        defaultEffort: 'low',
        tools: ['Read', ...BOARD_TOOLS],
        ruleIds: [],
        runbookIds: [],
        roleIds: [],
        excludedRuleIds: [],
        excludedRunbookIds: [],
        projectIds: [project],
      })
    ).json.id as number;
  const [leadId, workerId] = [await agent('Lead'), await agent('Worker')];
  const seat = async (agentId: number): Promise<number> =>
    (await h.api(user, 'POST', '/api/v1/org/seats', { agentId })).json.id as number;
  await h.api(user, 'POST', '/api/v1/org/lines', {
    fromSeatId: await seat(leadId),
    toSeatId: await seat(workerId),
    kind: 'delegate',
  });
  w = { user, project, leadId, workerId };
}, 120_000);

afterAll(async () => {
  for (const open of gates.values()) open('ok');
  await h.stop();
}, 60_000);

// Starts a session of the agent over the socket with this text and returns its first run.
const startOwn = async (agentId: number, text: string): Promise<Run> => {
  const socket = h.connect(w.user);
  await socket.opened;
  socket.send({ type: 'send', agentId, projectId: w.project, text });
  const run = await until(() => runs.find((candidate) => candidate.prompt === text));
  await socket.close();
  return run;
};

// A queued card assigned to the worker, made by the owner.
const queuedCard = async (title: string): Promise<number> => {
  const made = await h.api(w.user, 'POST', '/api/v1/tasks', {
    title,
    projectId: w.project,
    assignedAgentId: w.workerId,
  });
  const id = made.json.id as number;
  const queued = await h.api(w.user, 'POST', `/api/v1/tasks/${id}/move`, {
    version: made.json.version as number,
    to: 'queued',
  });
  expect(queued.status).toBe(200);
  return id;
};

const ownerMove = async (id: number, to: string): Promise<void> => {
  const card = await Task.findByPk(id);
  const moved = await h.api(w.user, 'POST', `/api/v1/tasks/${id}/move`, {
    version: card?.version,
    to,
  });
  expect(moved.status).toBe(200);
};

const runsOf = (sessionId: string): Array<Run> => runs.filter((run) => run.sessionId === sessionId);

const settled = async (sessionId: string, count: number): Promise<void> => {
  await until(() =>
    settles.filter((s) => s.sessionId === sessionId).length >= count ? true : undefined,
  );
};

describe('watching', () => {
  // Medium tier. Bug caught: the dispatcher not watching the card its worker accepted (so with the
  // report narrowed it hears nothing), the worker's mid-task settle still waking the dispatcher, a
  // status change not reaching the watcher or missing the card, statuses, reason or mover, the
  // first settle after the card left inProgress not reporting, a session woken by its own move, or
  // a card nobody watches waking somebody, or the dispatcher woken twice for one finished card, by
  // the watch and again by the settle report of the run that moved it.
  test('a lead watches its worker’s card and is woken by its status changes, not its settles', async () => {
    const card = await queuedCard('Build it');
    const other = await queuedCard('Not watched');
    const lead = await startOwn(w.leadId, 'GATE watch-l lead');
    const leadCall = toolsOf(lead);
    const workerId = /^sessionId: (\S+)$/.exec(
      await leadCall('dispatch_agent', {
        agentId: w.workerId,
        projectId: w.project,
        text: 'GATE watch-w build it',
      }),
    )?.[1];
    if (workerId === undefined) throw new Error('not dispatched');
    const worker = await until(() => runsOf(workerId)[0]);
    const workerCall = toolsOf(worker);

    await workerCall('accept_task', { id: card });
    const watches = await TaskWatch.findAll({ where: { watcherSessionId: lead.sessionId } });
    expect(watches.map((row) => [row.targetKind, Number(row.targetId)])).toEqual([['task', card]]);

    // settles mid-task: asked by the gate, its lead told nothing
    holdNext(workerId, 'watch-ask');
    release('watch-w');
    const ask = await until(() => runsOf(workerId)[1]);
    expect(ask.prompt).toContain(`card #${card}`);

    expect(
      await toolsOf(ask)('move_task', { id: card, to: 'needsReview', reason: 'ready' }),
    ).toContain('now needsReview');
    const [woken] = await until(() => (lead.sent.length > 0 ? lead.sent : undefined));
    expect(woken).toStartWith('<hub-message>\n');
    expect(woken).toContain(
      `Card #${card} "Build it" moved from inProgress to needsReview, by agent Worker (session ${workerId}). Reason: ready. (you watch the card)`,
    );
    expect(lead.sent).toHaveLength(1);

    // the run that moved the card ends: the watch already told the lead, so no report wakes it
    release('watch-ask');
    await settled(workerId, 2);
    await h.api(w.user, 'GET', '/api/v1/health');
    expect(lead.sent).toHaveLength(1);

    // the lead's own move, and a card nobody watches, wake nobody; the owner's move does
    await leadCall('move_task', { id: card, to: 'inReview' });
    await ownerMove(other, 'cancelled');
    await ownerMove(card, 'done');
    await until(() => (lead.sent.length > 1 ? true : undefined));
    await h.api(w.user, 'GET', '/api/v1/health');
    expect(lead.sent).toHaveLength(2);
    expect(lead.sent[1]).toContain(
      `Card #${card} "Build it" moved from inReview to done, by the user`,
    );
    expect(runsOf(workerId)).toHaveLength(2);
    release('watch-l');
    await settled(lead.sessionId, 1);
  });
});

// A lead running under a gate, and the worker it dispatched under `workerGate`, started along the
// tools' own path so the lead is the worker's dispatcher.
const leadAndWorker = async (
  leadGate: string,
  workerGate: string,
): Promise<{ lead: Run; leadCall: Call; worker: Run; workerId: string }> => {
  const lead = await startOwn(w.leadId, `GATE ${leadGate} lead`);
  const leadCall = toolsOf(lead);
  const workerId = /^sessionId: (\S+)$/.exec(
    await leadCall('dispatch_agent', {
      agentId: w.workerId,
      projectId: w.project,
      text: `GATE ${workerGate} build it`,
    }),
  )?.[1];
  if (workerId === undefined) throw new Error('not dispatched');
  return { lead, leadCall, worker: await until(() => runsOf(workerId)[0]), workerId };
};

describe('answering a wait', () => {
  // Medium tier. Bug caught: the owner's answer to a card blocked on them never reaching the agent
  // that asked (it sleeps on a card nobody tells it moved), reaching it twice when it watches the
  // card, reaching it only when it watches, or the card coming back unheld so the agent's own
  // moves on it are refused.
  test('the owner’s decision wakes the asker once, watching or not, and hands the card back', async () => {
    const [watched, unwatched] = [await queuedCard('Watched ask'), await queuedCard('Plain ask')];
    const { lead, worker, workerId } = await leadAndWorker('ans-l', 'ans-w');
    const call = toolsOf(worker);
    for (const id of [watched, unwatched]) {
      await call('accept_task', { id });
      await call('move_task', { id, to: 'blocked', reason: 'which key?', blockedBy: 'patrick' });
    }
    await call('watch', { kind: 'task', id: watched });
    expect(worker.sent).toHaveLength(0);

    const answer = async (
      id: number,
      decision: 'approved' | 'rejected',
      reason = '',
    ): Promise<void> => {
      const card = await Task.findByPk(id);
      const moved = await h.api(w.user, 'POST', `/api/v1/tasks/${id}/move`, {
        version: card?.version,
        to: 'inProgress',
        decision,
        ...(reason === '' ? {} : { reason }),
      });
      expect(moved.status).toBe(200);
    };
    await answer(watched, 'approved');
    await until(() => (worker.sent.length > 0 ? true : undefined));
    await answer(unwatched, 'rejected', 'use the prod key');
    await until(() => (worker.sent.length > 1 ? true : undefined));
    await h.api(w.user, 'GET', '/api/v1/health');

    expect(worker.sent).toHaveLength(2);
    expect(worker.sent[0]).toContain(`#${watched} Watched ask`);
    expect(worker.sent[0]).toContain(`Patrick approved #${watched} Watched ask.`);
    expect(worker.sent[0]).toContain('The card is now inProgress');
    expect(worker.sent[1]).toContain(`Patrick rejected #${unwatched} Plain ask: use the prod key.`);
    expect(worker.sent[1]).toContain('You hold it again.');
    for (const id of [watched, unwatched]) {
      const row = await Task.findByPk(id);
      expect([row?.status, row?.acceptedSessionId]).toEqual(['inProgress', workerId]);
    }
    // the history keeps the decision as the move's note
    const last = await TaskEvent.findOne({ where: { taskId: watched }, order: [['id', 'DESC']] });
    expect([last?.actorKind, last?.note]).toEqual(['owner', 'Approved']);
    // the other watcher is woken as usual
    await until(() =>
      lead.sent.some((text) => text.includes(`Card #${watched} "Watched ask" moved from blocked`))
        ? true
        : undefined,
    );
    release('ans-w');
    release('ans-l');
  });
});

describe('the settle report of a watched card', () => {
  // Medium tier. Bug caught: a run that failed after moving its card being taken for good news
  // because the watch already woke the dispatcher, so the lead never hears the worker failed.
  test('a failed run after a move still reports to its dispatcher', async () => {
    const card = await queuedCard('Fail after move');
    const { lead, worker, workerId } = await leadAndWorker('fail-l', 'fail-w');
    const call = toolsOf(worker);
    await call('accept_task', { id: card });
    await call('move_task', { id: card, to: 'needsReview', reason: 'ready' });
    await until(() => (lead.sent.length > 0 ? true : undefined));
    release('fail-w', 'error');
    await until(() => (lead.sent.length > 1 ? true : undefined));
    expect(lead.sent[0]).toContain('moved from inProgress to needsReview');
    expect(lead.sent[1]).toContain(workerId);
    expect(lead.sent[1]).not.toContain('moved from');
    release('fail-l');
  });

  // Medium tier. Bug caught: a worker the owner stopped while holding a card telling nobody, so the
  // card sits inProgress with a dead holder and its dispatcher never hears.
  test('a cancelled worker holding a card reports to its dispatcher', async () => {
    const card = await queuedCard('Stopped holding');
    const { lead, worker, workerId } = await leadAndWorker('stop-l', 'stop-w');
    await toolsOf(worker)('accept_task', { id: card });
    const socket = h.connect(w.user);
    await socket.opened;
    socket.send({ type: 'cancel', sessionId: workerId });
    const [report] = await until(() => (lead.sent.length > 0 ? lead.sent : undefined));
    expect(report).toContain(workerId);
    expect(report).toContain('stopped');
    expect((await Task.findByPk(card))?.status).toBe('inProgress');
    await socket.close();
    release('stop-l');
  });
});

describe('the end-of-task gate', () => {
  // High tier. Bug caught: a session that ends holding its card never asked (the card sits
  // inProgress forever), asked again and again instead of blocked (a loop of hub runs), blocked
  // without being asked first, or blocked as the wrong actor, with the wrong blockedBy or reason.
  test('a session ending with its card inProgress is asked once, then the hub blocks the card', async () => {
    const card = await queuedCard('Gate me');
    const worker = await startOwn(w.workerId, 'GATE gate-1 work');
    expect(await toolsOf(worker)('accept_task', { id: card })).toContain('now inProgress');
    release('gate-1');
    await until(async () => ((await Task.findByPk(card))?.status === 'blocked' ? true : undefined));
    const [, ask, extra] = runsOf(worker.sessionId);
    expect(ask?.prompt).toContain(`still hold card #${card} "Gate me" in inProgress`);
    expect(extra).toBeUndefined();
    const row = await Task.findByPk(card);
    expect([row?.blockedBy, row?.blockedReason, row?.acceptedSessionId]).toEqual([
      'lead',
      'ended without setting a status',
      null,
    ]);
    const last = await TaskEvent.findOne({ where: { taskId: card }, order: [['id', 'DESC']] });
    expect([last?.actorKind, last?.fromStatus, last?.toStatus]).toEqual([
      'hub',
      'inProgress',
      'blocked',
    ]);
    // the second settle was the last: the block starts no run, and nothing is asked again
    await settled(worker.sessionId, 2);
    await h.api(w.user, 'GET', '/api/v1/health');
    expect(runsOf(worker.sessionId)).toHaveLength(2);
  });

  // High tier. Bug caught: the gate asking a session that did set its card's status before it
  // ended, which would start a run for nothing on every finished task.
  test('a session that set its status before ending is not asked', async () => {
    const card = await queuedCard('Finish me');
    const worker = await startOwn(w.workerId, 'GATE gate-2 work');
    const call = toolsOf(worker);
    await call('accept_task', { id: card });
    expect(await call('move_task', { id: card, to: 'needsReview' })).toContain('now needsReview');
    release('gate-2');
    await settled(worker.sessionId, 1);
    await h.api(w.user, 'GET', '/api/v1/health');
    expect(runsOf(worker.sessionId)).toHaveLength(1);
    expect((await Task.findByPk(card))?.status).toBe('needsReview');
  });

  // High tier. Bug caught: the hub undoing a stop by starting the stopped session again with its
  // ask, blocking a card whose session was stopped mid-task, or keeping the ask across the stop so
  // the next normal settle blocks without asking again.
  test('a stop asks and blocks nothing, and the next normal settle asks afresh', async () => {
    const card = await queuedCard('Stop me');
    const worker = await startOwn(w.workerId, 'GATE gate-3 work');
    await toolsOf(worker)('accept_task', { id: card });
    holdNext(worker.sessionId, 'gate-3-ask');
    release('gate-3');
    await until(() => runsOf(worker.sessionId)[1]);
    const socket = h.connect(w.user);
    await socket.opened;
    socket.send({ type: 'cancel', sessionId: worker.sessionId });
    await settled(worker.sessionId, 2);
    await h.api(w.user, 'GET', '/api/v1/health');
    expect(runsOf(worker.sessionId)).toHaveLength(2);
    expect((await Task.findByPk(card))?.status).toBe('inProgress');

    socket.send({ type: 'send', sessionId: worker.sessionId, text: 'carry on' });
    const again = await until(() => runsOf(worker.sessionId)[3]);
    expect(again.prompt).toContain(`still hold card #${card} "Stop me"`);
    await socket.close();
    await until(async () => ((await Task.findByPk(card))?.status === 'blocked' ? true : undefined));
  });

  // High tier. Bug caught: the hub asking a paused session, whose ask would sit held until a resume,
  // or blocking the card of a session the owner paused on purpose.
  test('a paused session is neither asked nor blocked', async () => {
    const card = await queuedCard('Pause me');
    const worker = await startOwn(w.workerId, 'GATE gate-4 work');
    await toolsOf(worker)('accept_task', { id: card });
    const socket = h.connect(w.user);
    await socket.opened;
    socket.send({ type: 'pause', sessionId: worker.sessionId });
    await until(async () =>
      (await h.api(w.user, 'GET', `/api/v1/sessions/${worker.sessionId}`)).json.pause === 'pausing'
        ? true
        : undefined,
    );
    release('gate-4');
    await settled(worker.sessionId, 1);
    await h.api(w.user, 'GET', '/api/v1/health');
    expect(runsOf(worker.sessionId)).toHaveLength(1);
    expect((await Task.findByPk(card))?.status).toBe('inProgress');

    // nothing was held for it either: after the resume its next run is the owner's message alone
    socket.send({ type: 'resume', sessionId: worker.sessionId });
    await until(async () =>
      (await h.api(w.user, 'GET', `/api/v1/sessions/${worker.sessionId}`)).json.pause === 'none'
        ? true
        : undefined,
    );
    socket.send({ type: 'send', sessionId: worker.sessionId, text: 'carry on' });
    const next = await until(() => runsOf(worker.sessionId)[1]);
    expect(next.prompt).toBe('carry on');
    await socket.close();
    await until(async () => ((await Task.findByPk(card))?.status === 'blocked' ? true : undefined));
  });
});
