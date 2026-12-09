import { withDispatchCard } from './dispatchCard';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import type { RunOptions, startTurn, TurnPrompt } from '../modules/claude/execute';
import type { HubToolDefinition } from '../modules/claude/tools';
import type { ToolText } from '../modules/claude/tools/contract';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { textOf } from '../modules/claude/turnInput';

/*
 * Watches and the end-of-task gate (modules/board/watches.ts, sessions/boardWake.ts, the narrowed
 * settle report in sessions/reports.ts): the real app, database, dispatch, turns and reports, with
 * the agent runner replaced by a stub (harness.ts, as in hub-tools.test.ts), each hub tool called
 * through the handler its run was given. Run with the compose stack up: see harness.ts.
 *
 * The gate is a state machine on a session's settles, High tier: a test for each of its edges (asked
 * once; then blocked by the hub; never asked when the status was set; a stop asks and blocks nothing;
 * the next settle after a stop asks afresh; a pause asks and blocks nothing; a resume carries no ask).
 * The watch flow is Medium tier: one test per contract of a lead and the worker it dispatched
 * (the default watch, the narrowed report, the wake-ups, the report a watch wake-up spares, the moves
 * that must wake nobody), each started from its own lead and worker. A dispatch with no card keeping its settle
 * report, and wait_for_agents and stop_agent taking theirs, are hub-tools.test.ts's "getting the
 * results back" flows, which run through the same narrowed path.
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
  typeof prompt === 'string' ? prompt : textOf(prompt.at(-1) ?? '');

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
    const result = (await definition.handler(await withDispatchCard(tool, input), {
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
  const project = await h.newProject(user, 'alpha');
  const agent = async (name: string): Promise<number> =>
    h.newAgent(user, { name, tools: ['Read', ...BOARD_TOOLS], projectIds: [project] });
  const [leadId, workerId] = [await agent('Lead'), await agent('Worker')];
  await h.newLine(user, await h.newSeat(user, leadId), await h.newSeat(user, workerId));
  w = { user, project, leadId, workerId };
});

// A run a test left open counts against the account's running sessions, so each test ends the runs
// it started.
afterEach(() => {
  for (const open of gates.values()) open('ok');
  gates.clear();
});

afterAll(async () => {
  for (const open of gates.values()) open('ok');
  await ownerSocket?.close();
  await h.stop();
});

// One socket for the owner, opened by the first start and closed with the file: a session started
// over a socket outlives it, and the handshake and close are not what a start test is about.
let ownerSocket: ReturnType<Harness['connect']> | undefined;

// Starts a session of the agent over the socket with this text and returns its first run.
const openOwnerSocket = async (): Promise<NonNullable<typeof ownerSocket>> => {
  ownerSocket ??= h.connect(w.user);
  await ownerSocket.opened;
  return ownerSocket;
};

const startOwn = async (agentId: number, text: string): Promise<Run> => {
  const ownerSocket = await openOwnerSocket();
  ownerSocket.send({ type: 'send', agentId, projectId: w.project, text });
  return until(() => runs.find((candidate) => candidate.prompt === text));
};

// A queued card assigned to the worker, written with one insert: the tests start from it rather than
// from the owner's create and move to queued, two whole board writes that are not what they test.
// It carries one step, as a worker finishing a card must have one (board/moves.ts).
const queuedCard = async (title: string, planId?: number): Promise<number> => {
  const { id } = await Task.create({
    userId: w.user,
    title,
    projectId: w.project,
    assignedAgentId: w.workerId,
    status: 'queued',
    ...(planId === undefined ? {} : { planId }),
  });
  const { default: TaskTodo } = await import('../database/models/TaskTodo');
  await TaskTodo.create({ taskId: id, userId: w.user, text: 'step', done: true });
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

// The worker accepts the card; the lead's wake for that accept is awaited and taken out of
// `lead.sent`, so the tests count what comes after it (the accept's own wake is asserted by the
// "accept wakes its dispatcher once" test).
const acceptWatched = async (lead: Run, workerCall: Call, card: number): Promise<void> => {
  await workerCall('accept_task', { id: card });
  await until(() => (lead.sent.length > 0 ? true : undefined));
  lead.sent.splice(0);
};

// A lead and the worker it dispatched, the worker holding a queued card it accepted.
const workerHolding = async (
  gate: string,
  title: string,
  planId?: number,
): Promise<{
  card: number;
  lead: Run;
  leadCall: Call;
  worker: Run;
  workerCall: Call;
  workerId: string;
}> => {
  const card = await queuedCard(title, planId);
  const pair = await leadAndWorker(`${gate}-l`, `${gate}-w`);
  const workerCall = toolsOf(pair.worker);
  await acceptWatched(pair.lead, workerCall, card);
  return { card, ...pair, workerCall };
};

// The message a watch wake-up sends the lead when the worker moves its card to needsReview.
const finish = async (held: { card: number; workerCall: Call }): Promise<void> => {
  await held.workerCall('move_task', { id: held.card, to: 'needsReview', reason: 'ready' });
};

const newPlan = async (title: string): Promise<number> => {
  const { default: BoardPlan } = await import('../database/models/BoardPlan');
  return (await BoardPlan.create({ userId: w.user, projectId: w.project, title })).id;
};

describe('watching', () => {
  // Medium tier. Bug caught: the dispatcher not watching the card its worker accepted, so with the
  // report narrowed it hears nothing.
  test('a lead watches the card its worker accepted', async () => {
    const { card, lead } = await workerHolding('wa', 'Build it');
    const watches = await TaskWatch.findAll({ where: { watcherSessionId: lead.sessionId } });
    expect(watches.map((row) => [row.targetKind, Number(row.targetId)])).toEqual([['task', card]]);
  });

  // Medium tier. Bug caught (live smoke): the default watch added after the accept's change was told,
  // so the dispatcher missed queued to inProgress; or, once fixed, a dispatcher that watched the card
  // or its plan already woken twice for it.
  test('the accept wakes its dispatcher once: a new default watch, a card watch, a plan watch', async () => {
    const cases: Array<[string, 'none' | 'task' | 'plan']> = [
      ['ac1', 'none'],
      ['ac2', 'task'],
      ['ac3', 'plan'],
    ];
    for (const [gate, already] of cases) {
      const plan = await newPlan(`Accept ${gate}`);
      const card = await queuedCard(`Accepted ${gate}`, plan);
      const { lead, worker } = await leadAndWorker(`${gate}-l`, `${gate}-w`);
      if (already !== 'none') {
        await TaskWatch.create({
          userId: w.user,
          watcherSessionId: lead.sessionId,
          targetKind: already,
          targetId: already === 'task' ? card : plan,
        });
      }
      await toolsOf(worker)('accept_task', { id: card });
      await until(() => (lead.sent.length > 0 ? true : undefined));
      await h.api(w.user, 'GET', '/api/v1/health');
      expect(lead.sent).toHaveLength(1);
      expect(lead.sent[0]).toContain(
        `Card #${card} "Accepted ${gate}" moved from queued to inProgress, by agent Worker (session ${worker.sessionId}).`,
      );
    }
  });

  // Medium tier. Bug caught: the worker's mid-task settle waking the dispatcher, or the gate not
  // asking the worker what became of its card.
  test('a worker settling mid-task is asked by the gate and its lead is told nothing', async () => {
    const { card, lead, workerId } = await workerHolding('wb', 'Settle mid-task');
    holdNext(workerId, 'wb-ask');
    release('wb-w');
    const ask = await until(() => runsOf(workerId)[1]);
    expect(ask.prompt).toContain(`card #${card}`);
    await settled(workerId, 1);
    await h.api(w.user, 'GET', '/api/v1/health');
    expect(lead.sent).toHaveLength(0);
  });

  // Medium tier. Bug caught: a status change not reaching the watcher or missing the card,
  // statuses, reason or mover.
  test('a status change of a watched card wakes the lead with the statuses, reason and mover', async () => {
    const held = await workerHolding('wc', 'Build it');
    await finish(held);
    const [woken] = await until(() => (held.lead.sent.length > 0 ? held.lead.sent : undefined));
    expect(woken).toStartWith('<hub-message>\n');
    expect(woken).toContain(
      `Card #${held.card} "Build it" moved from inProgress to needsReview, by agent Worker (session ${held.workerId}). Reason: ready. (you watch the card)`,
    );
  });

  // Medium tier. Bug caught: the dispatcher woken twice for one finished card, by the watch and
  // again by the settle report of the run that moved it, or the first settle after the card left
  // inProgress not reporting at all.
  test('the run that moved the card ends and no report wakes the lead again', async () => {
    const held = await workerHolding('wd', 'Build it');
    await finish(held);
    await until(() => (held.lead.sent.length > 0 ? true : undefined));
    release('wd-w');
    await settled(held.workerId, 1);
    await h.api(w.user, 'GET', '/api/v1/health');
    expect(held.lead.sent).toHaveLength(1);
    expect(runsOf(held.workerId)).toHaveLength(1);
  });

  // Medium tier. Bug caught: a session woken by its own move, or a card nobody watches waking
  // somebody.
  test('the lead own move and a card nobody watches wake nobody', async () => {
    const held = await workerHolding('we', 'Build it');
    const other = await queuedCard('Not watched');
    await held.leadCall('move_task', { id: held.card, to: 'inReview' });
    await ownerMove(other, 'cancelled');
    await h.api(w.user, 'GET', '/api/v1/health');
    expect(held.lead.sent).toHaveLength(0);
  });

  // Medium tier. Bug caught: the owner's move of a watched card waking nobody.
  test('the owner move of a watched card wakes the lead', async () => {
    const held = await workerHolding('wf', 'Build it');
    await ownerMove(held.card, 'done');
    const [woken] = await until(() => (held.lead.sent.length > 0 ? held.lead.sent : undefined));
    expect(woken).toContain(
      `Card #${held.card} "Build it" moved from inProgress to done, by the user`,
    );
  });

  const watchesOf = async (sessionId: string): Promise<Array<[string, number]>> =>
    (
      await TaskWatch.findAll({ where: { watcherSessionId: sessionId }, order: [['id', 'ASC']] })
    ).map((row) => [row.targetKind, Number(row.targetId)]);

  // Medium tier. Bug caught: a plan-scope watch matching nothing, so a lead watching a whole plan
  // hears none of its cards.
  test('a plan watch from the watch tool wakes the lead for a card in that plan', async () => {
    const plan = await newPlan('Watched plan');
    const card = await queuedCard('In the plan', plan);
    // a second open card keeps the plan open: with one card, cancelling it would also finish the
    // plan, and the watcher would be told that too (planStatus.ts)
    await queuedCard('Still open', plan);
    const lead = await startOwn(w.leadId, 'GATE pw-l lead');
    expect(await toolsOf(lead)('watch', { kind: 'plan', id: plan })).toContain(`${plan}`);
    await ownerMove(card, 'cancelled');
    const [woken] = await until(() => (lead.sent.length > 0 ? lead.sent : undefined));
    expect(woken).toContain(
      `Card #${card} "In the plan" moved from queued to cancelled, by the user. Reason: none given. (you watch plan ${plan})`,
    );
  });

  // Medium tier. Bug caught: unwatch dropping the wrong watch or none, so a lead keeps hearing a
  // card it let go of (or loses the one it kept).
  test('unwatch stops the wake-ups of that card alone', async () => {
    const [gone, kept] = [await queuedCard('Let go'), await queuedCard('Kept')];
    const lead = await startOwn(w.leadId, 'GATE uw-l lead');
    const call = toolsOf(lead);
    await call('watch', { kind: 'task', id: gone });
    await call('watch', { kind: 'task', id: kept });
    await call('unwatch', { kind: 'task', id: gone });
    expect(await watchesOf(lead.sessionId)).toEqual([['task', kept]]);
    await ownerMove(gone, 'cancelled');
    await ownerMove(kept, 'cancelled');
    const [woken] = await until(() => (lead.sent.length > 0 ? lead.sent : undefined));
    expect(woken).toContain(`Card #${kept} "Kept"`);
    await h.api(w.user, 'GET', '/api/v1/health');
    expect(lead.sent).toHaveLength(1);
    expect(woken).not.toContain(`#${gone} `);
  });

  // Medium tier. Bug caught: a dispatcher whose agent defaults to plan watches the card instead, or
  // watches nothing, when its worker accepts a card that has a plan.
  test('a dispatcher whose defaultWatch is plan gets a plan watch when its worker accepts', async () => {
    const agent = (await h.api(w.user, 'GET', `/api/v1/agents/${w.leadId}`)).json;
    const set = async (defaultWatch: string): Promise<void> => {
      const put = await h.api(w.user, 'PUT', `/api/v1/agents/${w.leadId}`, {
        ...agent,
        defaultWatch,
      });
      expect(put.status).toBe(200);
    };
    await set('plan');
    try {
      const plan = await newPlan('Default plan');
      const held = await workerHolding('dp', 'Planned', plan);
      expect(await watchesOf(held.lead.sessionId)).toEqual([['plan', plan]]);
    } finally {
      await set('task');
    }
  });

  // Medium tier. Bug caught: dispatching to a worker that already holds its card adding the default
  // watch again (a duplicate row, or a failed insert that logs and drops the dispatch).
  test('dispatching again to a worker holding a card leaves one default watch', async () => {
    const held = await workerHolding('dd', 'Dispatched twice');
    const again = await held.leadCall('dispatch_agent', {
      sessionId: held.workerId,
      text: 'carry on',
    });
    expect(again).not.toContain('refused');
    expect(await watchesOf(held.lead.sessionId)).toEqual([['task', held.card]]);
  });
});

describe('answering a wait', () => {
  // A worker holding a card it blocked on the owner; `watched` makes it watch the card as well as
  // the lead that dispatched it.
  const waiting = async (
    gate: string,
    title: string,
    watched: boolean,
  ): Promise<{ id: number; lead: Run; worker: Run; workerId: string }> => {
    const id = await queuedCard(title);
    const { lead, worker, workerId } = await leadAndWorker(`${gate}-l`, `${gate}-w`);
    const call = toolsOf(worker);
    await call('accept_task', { id });
    await call('move_task', { id, to: 'blocked', reason: 'which key?', blockedBy: 'owner' });
    if (watched) await call('watch', { kind: 'task', id });
    return { id, lead, worker, workerId };
  };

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

  // Medium tier. Bug caught: the owner's answer to a card blocked on them never reaching the agent
  // that asked (it sleeps on a card nobody tells it moved), or reaching it twice when it watches
  // the card.
  test('the owner’s approval wakes the asker once when it watches the card', async () => {
    const { id, worker } = await waiting('ansa', 'Watched ask', true);
    await answer(id, 'approved');
    await until(() => (worker.sent.length > 0 ? true : undefined));
    await h.api(w.user, 'GET', '/api/v1/health');
    expect(worker.sent).toHaveLength(1);
    expect(worker.sent[0]).toContain(`#${id} Watched ask`);
    expect(worker.sent[0]).toContain(`The owner approved #${id} Watched ask.`);
    expect(worker.sent[0]).not.toContain('Patrick');
    expect(worker.sent[0]).toContain('The card is now inProgress');
  });

  // Medium tier. Bug caught: the answer reaching the asker only when it watches the card.
  test('the owner’s rejection wakes the asker with the note when it does not watch', async () => {
    const { id, worker } = await waiting('ansb', 'Plain ask', false);
    await answer(id, 'rejected', 'use the prod key');
    await until(() => (worker.sent.length > 0 ? true : undefined));
    expect(worker.sent[0]).toContain(`The owner rejected #${id} Plain ask: use the prod key.`);
    expect(worker.sent[0]).not.toContain('Patrick');
    expect(worker.sent[0]).toContain('You hold it again.');
  });

  // Medium tier. Bug caught: the card coming back unheld so the agent's own moves on it are
  // refused, or the history losing the decision as the move's note.
  test('the owner’s decision hands the card back held, with the decision as the history note', async () => {
    const { id, worker, workerId } = await waiting('ansc', 'Handed back', false);
    await answer(id, 'approved');
    await until(() => (worker.sent.length > 0 ? true : undefined));
    const row = await Task.findByPk(id);
    expect([row?.status, row?.acceptedSessionId]).toEqual(['inProgress', workerId]);
    const last = await TaskEvent.findOne({ where: { taskId: id }, order: [['id', 'DESC']] });
    expect([last?.actorKind, last?.note]).toEqual(['owner', 'Approved']);
  });

  // Medium tier. Bug caught: the other watcher of the card left out of the owner's answer.
  test('the owner’s decision wakes the lead that watches the card as usual', async () => {
    const { id, lead } = await waiting('ansd', 'Watched by lead', false);
    await answer(id, 'approved');
    await until(() =>
      lead.sent.some((text) => text.includes(`Card #${id} "Watched by lead" moved from blocked`))
        ? true
        : undefined,
    );
  });
});

describe('reassigning a card its session holds', () => {
  const heldNames = async (): Promise<{ adminId: number; otherId: number }> => {
    const { default: Agent } = await import('../database/models/Agent');
    const [adminId, otherId] = [
      await h.newAgent(w.user, { name: 'Admin', tools: ['Read'], projectIds: [w.project] }),
      await h.newAgent(w.user, { name: 'Newcomer', tools: ['Read'], projectIds: [w.project] }),
    ];
    await Agent.update({ boardAdmin: true }, { where: { id: adminId } });
    // the lead leads the newcomer too, so it still sees the card when it is handed over
    const { default: OrgSeat } = await import('../database/models/OrgSeat');
    const leadSeat = await OrgSeat.findOne({ where: { userId: w.user, agentId: w.leadId } });
    await h.newLine(w.user, leadSeat?.id ?? 0, await h.newSeat(w.user, otherId));
    return { adminId, otherId };
  };

  const reassign = async (
    id: number,
    by: { kind: 'owner' } | { kind: 'agent'; agentId: number; sessionId: string },
    assignedAgentId: number | null,
  ): Promise<void> => {
    const tasks = await import('../modules/board/tasks');
    if (by.kind === 'owner') {
      const card = await Task.findByPk(id);
      await tasks.updateTask(w.user, id, { version: card?.version ?? 0, assignedAgentId });
      return;
    }
    await tasks.updateTaskAsAgent(w.user, by, id, { fields: { assignedAgentId }, todos: {} });
  };

  const settle = async (): Promise<void> => {
    await h.api(w.user, 'GET', '/api/v1/health');
  };

  // High tier (who holds a card). Bug caught: the session that held a reassigned card never told it
  // lost it (the default is that nobody but its dispatcher watches), so it keeps working on a card
  // it no longer holds and learns only from a refused move. One row per editor.
  test.each<['the owner' | 'a lead' | 'a board admin', string]>([
    ['the owner', 'Newcomer'],
    ['a lead', 'nobody'],
    ['a board admin', 'Newcomer'],
  ])('%s reassigning it tells the holder once, naming the new assignee', async (who, assignee) => {
    const held = await workerHolding(`ra-${who.slice(-3)}`, `Reassign by ${who}`);
    const { adminId, otherId } = await heldNames();
    const editor =
      who === 'the owner'
        ? ({ kind: 'owner' } as const)
        : who === 'a lead'
          ? ({ kind: 'agent', agentId: w.leadId, sessionId: held.lead.sessionId } as const)
          : ({
              kind: 'agent',
              agentId: adminId,
              sessionId: (await startOwn(adminId, `GATE ra-admin-${held.card} admin`)).sessionId,
            } as const);
    await reassign(held.card, editor, assignee === 'nobody' ? null : otherId);
    await until(() => (held.worker.sent.length > 0 ? true : undefined));
    await settle();
    expect(held.worker.sent).toHaveLength(1);
    expect(held.worker.sent[0]).toContain(
      `Card #${held.card} "Reassign by ${who}" was reassigned to ${assignee} by`,
    );
    expect(held.worker.sent[0]).toContain('back in queued');
    expect(held.worker.sent[0]).toContain('do not move it');
  });

  // High tier. Bug caught: a holder that also watches the card sent both the reassign message and
  // the watcher's move line, and the dispatcher, which watches as usual, left out.
  test('a holder that watches the card gets one message, its dispatcher the move wake', async () => {
    const held = await workerHolding('rb', 'Reassign watched');
    await held.workerCall('watch', { kind: 'task', id: held.card });
    const { otherId } = await heldNames();
    await reassign(held.card, { kind: 'owner' }, otherId);
    await until(() => (held.worker.sent.length > 0 ? true : undefined));
    await until(() => (held.lead.sent.length > 0 ? true : undefined));
    await settle();
    expect(held.worker.sent).toHaveLength(1);
    expect(held.worker.sent[0]).toContain('was reassigned to Newcomer by the user');
    expect(held.lead.sent).toHaveLength(1);
    expect(held.lead.sent[0]).toContain(
      `Card #${held.card} "Reassign watched" moved from inProgress to queued, by the user`,
    );
  });
});

describe('the settle report of a watched card', () => {
  // Medium tier. Bug caught: a run that failed after moving its card being taken for good news
  // because the watch already woke the dispatcher, so the lead never hears the worker failed.
  test('a failed run after a move still reports to its dispatcher', async () => {
    const card = await queuedCard('Fail after move');
    const { lead, worker, workerId } = await leadAndWorker('fail-l', 'fail-w');
    const call = toolsOf(worker);
    await acceptWatched(lead, call, card);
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
    await acceptWatched(lead, toolsOf(worker), card);
    (await openOwnerSocket()).send({ type: 'cancel', sessionId: workerId });
    const [report] = await until(() => (lead.sent.length > 0 ? lead.sent : undefined));
    expect(report).toContain(workerId);
    expect(report).toContain('stopped');
    expect((await Task.findByPk(card))?.status).toBe('inProgress');
    release('stop-l');
  });
});

describe('the end-of-task gate failing', () => {
  // Medium tier. Bug caught: a worker whose normal run ended holding a card is spared its report
  // for the block that would wake the lead; when the gate's ask fails (here the session's project
  // was deleted, so the hub message is refused) no block comes and the lead hears nothing.
  test('a failed ask sends the spared report to the dispatcher', async () => {
    const doomed = (await h.api(w.user, 'POST', '/api/v1/projects', { name: 'doomed' })).json
      .id as number;
    const worker = (await h.api(w.user, 'GET', `/api/v1/agents/${w.workerId}`)).json;
    const put = await h.api(w.user, 'PUT', `/api/v1/agents/${w.workerId}`, {
      ...worker,
      projectIds: [w.project, doomed],
    });
    expect(put.status).toBe(200);
    const card = await queuedCard('Ask fails');
    const lead = await startOwn(w.leadId, 'GATE ask-l lead');
    const workerSession = /^sessionId: (\S+)$/.exec(
      await toolsOf(lead)('dispatch_agent', {
        agentId: w.workerId,
        projectId: doomed,
        text: 'GATE ask-w build it',
      }),
    )?.[1];
    if (workerSession === undefined) throw new Error('not dispatched');
    const run = await until(() => runsOf(workerSession)[0]);
    await acceptWatched(lead, toolsOf(run), card);
    expect((await h.api(w.user, 'DELETE', `/api/v1/projects/${doomed}`)).status).toBe(204);
    release('ask-w');
    const [report] = await until(() => (lead.sent.length > 0 ? lead.sent : undefined));
    expect(report).toContain(workerSession);
    expect(report).not.toContain('moved from');
    expect((await Task.findByPk(card))?.status).toBe('inProgress');
    release('ask-l');
  });
});

describe('the end-of-task gate', () => {
  // A worker session that accepted a card and is running under `gate`.
  const holding = async (
    gate: string,
    title: string,
  ): Promise<{ card: number; worker: Run; call: Call }> => {
    const card = await queuedCard(title);
    const worker = await startOwn(w.workerId, `GATE ${gate} work`);
    const call = toolsOf(worker);
    await call('accept_task', { id: card });
    return { card, worker, call };
  };

  const blocked = async (card: number): Promise<void> => {
    await until(async () => ((await Task.findByPk(card))?.status === 'blocked' ? true : undefined));
  };

  // High tier. Bug caught: a session that ends holding its card never asked (the card sits
  // inProgress forever), or asked again and again instead of blocked (a loop of hub runs).
  test('a session ending with its card inProgress is asked once', async () => {
    const { card, worker } = await holding('gate-1', 'Gate me');
    release('gate-1');
    await blocked(card);
    const [, ask, extra] = runsOf(worker.sessionId);
    expect(ask?.prompt).toContain(`still hold card #${card} "Gate me" in inProgress`);
    expect(extra).toBeUndefined();
    // the second settle was the last: the block starts no run, and nothing is asked again
    await settled(worker.sessionId, 2);
    await h.api(w.user, 'GET', '/api/v1/health');
    expect(runsOf(worker.sessionId)).toHaveLength(2);
  });

  // High tier. Bug caught: the card blocked without being asked first, or blocked as the wrong
  // actor, with the wrong blockedBy or reason.
  test('after the ask the hub blocks the card as the lead with the ended-without-status reason', async () => {
    const { card } = await holding('gate-1b', 'Block me');
    release('gate-1b');
    await blocked(card);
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
  });

  // High tier. Bug caught: the gate asking a session that did set its card's status before it
  // ended, which would start a run for nothing on every finished task.
  test('a session that set its status before ending is not asked', async () => {
    const { card, worker, call } = await holding('gate-2', 'Finish me');
    expect(await call('move_task', { id: card, to: 'needsReview' })).toContain('now needsReview');
    release('gate-2');
    await settled(worker.sessionId, 1);
    await h.api(w.user, 'GET', '/api/v1/health');
    expect(runsOf(worker.sessionId)).toHaveLength(1);
    expect((await Task.findByPk(card))?.status).toBe('needsReview');
  });

  // A worker holding a card whose ask run was stopped by the owner.
  const stopped = async (
    gate: string,
    title: string,
  ): Promise<{ card: number; worker: Run; socket: ReturnType<Harness['connect']> }> => {
    const { card, worker } = await holding(gate, title);
    holdNext(worker.sessionId, `${gate}-ask`);
    release(gate);
    await until(() => runsOf(worker.sessionId)[1]);
    const socket = await openOwnerSocket();
    socket.send({ type: 'cancel', sessionId: worker.sessionId });
    await settled(worker.sessionId, 2);
    await h.api(w.user, 'GET', '/api/v1/health');
    return { card, worker, socket };
  };

  // High tier. Bug caught: the hub undoing a stop by starting the stopped session again with its
  // ask, or blocking a card whose session was stopped mid-task.
  test('a stop asks and blocks nothing', async () => {
    const { card, worker } = await stopped('gate-3', 'Stop me');
    expect(runsOf(worker.sessionId)).toHaveLength(2);
    expect((await Task.findByPk(card))?.status).toBe('inProgress');
  });

  // High tier. Bug caught: the ask kept across the stop so the next normal settle blocks without
  // asking again.
  test('the next normal settle after a stop asks afresh', async () => {
    const { card, worker, socket } = await stopped('gate-3b', 'Stop me again');
    socket.send({ type: 'send', sessionId: worker.sessionId, text: 'carry on' });
    const again = await until(() => runsOf(worker.sessionId)[3]);
    expect(again.prompt).toContain(`still hold card #${card} "Stop me again"`);
    await blocked(card);
  });

  // A worker holding a card whose session the owner has paused while it ran.
  const paused = async (
    gate: string,
    title: string,
  ): Promise<{ card: number; worker: Run; socket: ReturnType<Harness['connect']> }> => {
    const { card, worker } = await holding(gate, title);
    const socket = await openOwnerSocket();
    socket.send({ type: 'pause', sessionId: worker.sessionId });
    await until(async () =>
      (await h.api(w.user, 'GET', `/api/v1/sessions/${worker.sessionId}`)).json.pause === 'pausing'
        ? true
        : undefined,
    );
    release(gate);
    await settled(worker.sessionId, 1);
    await h.api(w.user, 'GET', '/api/v1/health');
    return { card, worker, socket };
  };

  // High tier. Bug caught: the hub asking a paused session, whose ask would sit held until a
  // resume, or blocking the card of a session the owner paused on purpose.
  test('a paused session is neither asked nor blocked', async () => {
    const { card, worker } = await paused('gate-4', 'Pause me');
    expect(runsOf(worker.sessionId)).toHaveLength(1);
    expect((await Task.findByPk(card))?.status).toBe('inProgress');
  });

  // High tier. Bug caught: an ask held for a paused session, sent on resume ahead of the owner's
  // message.
  test('after a resume the next run of a paused session is the owner message alone', async () => {
    const { card, worker, socket } = await paused('gate-4b', 'Resume me');
    socket.send({ type: 'resume', sessionId: worker.sessionId });
    await until(async () =>
      (await h.api(w.user, 'GET', `/api/v1/sessions/${worker.sessionId}`)).json.pause === 'none'
        ? true
        : undefined,
    );
    socket.send({ type: 'send', sessionId: worker.sessionId, text: 'carry on' });
    const next = await until(() => runsOf(worker.sessionId)[1]);
    expect(next.prompt).toBe('carry on');
    await blocked(card);
  });
});
