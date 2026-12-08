import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import type { RunOptions, startTurn, TurnPrompt } from '../modules/claude/execute';
import type { HubToolDefinition } from '../modules/claude/tools';
import type { ToolText } from '../modules/claude/tools/contract';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { textOf } from '../modules/claude/turnInput';

/*
 * A plan's after action review (modules/board/aar.ts, the wake in sessions/boardWake.ts, the tools in
 * claude/tools/aar.ts): the real app, database, dispatch, turns and board wakes, with the agent
 * runner replaced by a stub (harness.ts, as in board-verify.test.ts), each hub tool called through
 * the handler its run was given. Medium tier: one integration test per contract. The quote check is
 * what keeps a cause from being invented and the read check what keeps another agent out of a plan's
 * review, so those two are covered from both sides, accepted and refused.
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

// A run stays open until release(name): one whose text starts `GATE <name>`.
const gates = new Map<string, () => void>();

const newestText = (prompt: TurnPrompt): string =>
  typeof prompt === 'string' ? prompt : textOf(prompt.at(-1) ?? '');

const stubRunner: typeof startTurn = (prompt, session, options, { emit }) => {
  const text = newestText(prompt);
  const run: Run = { sessionId: session.id, prompt: text, options, sent: [], finished: false };
  runs.push(run);
  const ended = Promise.withResolvers<undefined>();
  const gate = /^GATE (\S+)/.exec(text)?.[1];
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
      cancelled: false,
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
      cancelled: false,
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
      ended.resolve(undefined);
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

const BOARD_TOOLS = ['mcp__hub__accept_task', 'mcp__hub__move_task'];
const AAR_TOOLS = ['mcp__hub__read_aar_pack', 'mcp__hub__submit_aar'];

let h: Harness;
let BoardPlan: typeof import('../database/models/BoardPlan').default;
let PlanSession: typeof import('../database/models/PlanSession').default;
let Task: typeof import('../database/models/Task').default;
let TaskTodo: typeof import('../database/models/TaskTodo').default;

interface World {
  user: number;
  project: number;
  bossId: number;
  leadId: number;
  workerId: number;
  strangerId: number;
}

let w: World;

beforeAll(async () => {
  h = await startHarness({
    runner: stubRunner,
    measureTokens: async (texts) => Promise.resolve(texts.map((text) => text.length)),
    measureToolTokens: async (tools) => Promise.resolve(tools.length),
    measureHubToolTokens: async () => Promise.resolve(1),
  });
  ({ default: BoardPlan } = await import('../database/models/BoardPlan'));
  ({ default: PlanSession } = await import('../database/models/PlanSession'));
  ({ default: Task } = await import('../database/models/Task'));
  ({ default: TaskTodo } = await import('../database/models/TaskTodo'));
  const user = await h.newUser();
  await h.newAccount(user);
  const project = await h.newProject(user, 'alpha');
  const agent = async (name: string, tools: Array<string>): Promise<number> =>
    h.newAgent(user, { name, tools: ['Read', ...tools], projectIds: [project] });
  const [bossId, leadId, workerId, strangerId] = [
    await agent('Boss', AAR_TOOLS),
    await agent('Lead', AAR_TOOLS),
    await agent('Worker', BOARD_TOOLS),
    await agent('Stranger', AAR_TOOLS),
  ];
  const [bossSeat, leadSeat] = [await h.newSeat(user, bossId), await h.newSeat(user, leadId)];
  await h.newLine(user, bossSeat, leadSeat);
  w = { user, project, bossId, leadId, workerId, strangerId };
});

// A run a test left open counts against the account's running sessions.
afterEach(() => {
  for (const open of gates.values()) open();
  gates.clear();
});

afterAll(async () => {
  for (const open of gates.values()) open();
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

const INTENT = 'Customers can export their reports as CSV by the end of the week.';

// A plan made by a planning session of the lead (the leader the review is sent to), with one queued
// card per title for the worker.
const planWithCards = async (
  name: string,
  titles: Array<string>,
): Promise<{ plan: number; leader: Run; cards: Array<number> }> => {
  const leader = await startOwn(w.leadId, `GATE ${name}-lead planning`);
  const { id: plan } = await BoardPlan.create({
    userId: w.user,
    title: `Plan ${name}`,
    projectId: w.project,
    paragraphs: { intent: INTENT },
    measures: [{ kind: 'effectiveness', text: 'the CSV opens in a spreadsheet' }],
  });
  await PlanSession.create({
    userId: w.user,
    sequence: 'rapid',
    status: 'committed',
    agentId: w.leadId,
    sessionId: leader.sessionId,
    planId: plan,
  });
  const cards: Array<number> = [];
  for (const title of titles) cards.push(await queuedCard(plan, title));
  return { plan, leader, cards };
};

const queuedCard = async (planId: number, title: string): Promise<number> => {
  const { id } = await Task.create({
    userId: w.user,
    title,
    projectId: w.project,
    planId,
    assignedAgentId: w.workerId,
    status: 'queued',
  });
  await TaskTodo.create({ taskId: id, userId: w.user, text: 'step', done: true });
  return id;
};

const reviewsIn = (run: Run): Array<string> =>
  run.sent.filter((text) => text.includes('after action review begins'));

describe('the review begins when the last card closes', () => {
  // Bug caught: no wake when the last card closes, a wake while a card is still open, or a second
  // wake when more cards close in the finished plan later (aarStartedAt claimed once); the start
  // never reaching the owner's open clients, so the Lessons page shows the plan as not reviewed.
  test('the leader is woken once, with the single question of a clean plan', async () => {
    const { plan, leader, cards } = await planWithCards('clean', ['Export', 'Docs']);
    const worker = toolsOf(await startOwn(w.workerId, 'GATE clean-w work'));
    const [first, second] = cards;
    if (first === undefined || second === undefined) throw new Error('two cards');
    for (const card of [first, second]) {
      await worker('accept_task', { id: card });
      await worker('move_task', { id: card, to: 'done' });
      if (card === first) {
        await Bun.sleep(30);
        expect(reviewsIn(leader)).toHaveLength(0);
      }
    }
    const message = await until(() => reviewsIn(leader)[0]);
    expect(message).toContain(INTENT);
    expect(message).toContain('What went right, and why?');
    expect(message).not.toContain('What was supposed to happen?');
    expect(message).toContain('why some plans execute better than others');
    // the claim was published before the wake went out
    await ownerSocket?.next(
      (frame: { kind?: string; row?: { id?: number } }) =>
        frame.kind === 'boardPlan' && frame.row?.id === plan,
      300,
    );
    // another card closing in the finished plan starts nothing again
    const late = await queuedCard(plan, 'Late');
    await worker('accept_task', { id: late });
    await worker('move_task', { id: late, to: 'done' });
    await Bun.sleep(50);
    expect(reviewsIn(leader)).toHaveLength(1);
    expect((await BoardPlan.findByPk(plan))?.aarStartedAt).not.toBeNull();
  });

  // Bug caught: a plan with a block read as clean (so it gets one question and its trouble goes
  // unexamined), or a troubled plan missing any of the four questions.
  test('a plan with a block gets the four questions', async () => {
    const { leader, cards } = await planWithCards('troubled', ['Flaky export']);
    const worker = toolsOf(await startOwn(w.workerId, 'GATE troubled-w work'));
    const [card] = cards;
    if (card === undefined) throw new Error('one card');
    await worker('accept_task', { id: card });
    await worker('move_task', { id: card, to: 'blocked', reason: 'the report API times out' });
    await worker('move_task', { id: card, to: 'inProgress' });
    await worker('move_task', { id: card, to: 'done' });
    const message = await until(() => reviewsIn(leader)[0]);
    for (const question of [
      '1. What was supposed to happen?',
      '2. What happened?',
      '3. Why was there a difference?',
      '4. What should be sustained, and what improved?',
    ]) {
      expect(message).toContain(question);
    }
    expect(message).not.toContain('What went right, and why?');
    expect(message).toContain('blocks 1');
    expect(message).toContain('the report API times out');
  });
});

describe('answering', () => {
  // Bug caught: an invented cause accepted (no quote check, or a check against something other than
  // the freshly compiled pack), or a real quote refused, or the stored review not showing on the plan.
  test('a quote not in the pack is refused by name, a real one is stored on the plan', async () => {
    const { plan, leader, cards } = await planWithCards('answer', ['Flaky export']);
    const worker = toolsOf(await startOwn(w.workerId, 'GATE answer-w work'));
    const [card] = cards;
    if (card === undefined) throw new Error('one card');
    await worker('accept_task', { id: card });
    await worker('move_task', { id: card, to: 'blocked', reason: 'the report API times out' });
    await worker('move_task', { id: card, to: 'inProgress' });
    await worker('move_task', { id: card, to: 'done' });
    const message = await until(() => reviewsIn(leader)[0]);
    const line = message.split('\n').find((text) => text.includes('the report API times out'));
    const label = /^(\[[^\]]+\])/.exec(line ?? '')?.[1];
    if (label === undefined) throw new Error('no labelled line holds the block reason');
    const answers = (cause: { quote: string; source: string }): Record<string, unknown> => ({
      supposed: 'The CSV export ships this week',
      happened: 'The export was blocked once',
      causes: [{ cause: 'A slow dependency', ...cause }],
      sustain: [],
      improve: ['Ask for the API limits at planning'],
    });
    const call = toolsOf(leader);
    const invented = await call('submit_aar', {
      planId: plan,
      answers: answers({ quote: 'the database ran out of disk', source: label }),
    });
    expect(invented).toContain('causes[0]');
    expect(invented).toContain('not in the pack');
    const wrongLine = await call('submit_aar', {
      planId: plan,
      answers: answers({ quote: 'the report API times out', source: `[card #${card} title]` }),
    });
    expect(wrongLine).toContain('not under the line');
    expect((await BoardPlan.findByPk(plan))?.aar).toBeNull();
    const accepted = await call('submit_aar', {
      planId: plan,
      answers: answers({ quote: 'the report API times out', source: label }),
    });
    expect(accepted).toContain('stored as troubled');
    const page = await h.api(w.user, 'GET', `/api/v1/plans/${plan}`);
    expect(page.status).toBe(200);
    expect(
      (page.json as { aar: { kind: string; answers: { causes: Array<unknown> } } }).aar.kind,
    ).toBe('troubled');
    expect(
      await call('submit_aar', {
        planId: plan,
        answers: answers({ quote: 'the report API times out', source: label }),
      }),
    ).toContain('has its review already');
  });
});

describe('reading the pack', () => {
  // Bug caught: any agent holding the tool reading another leader's plan, or a lead of the leader
  // locked out of it.
  test('the leader and the lead above it read the pack, an agent outside the chain does not', async () => {
    const { plan, leader } = await planWithCards('read', ['Export']);
    const boss = toolsOf(await startOwn(w.bossId, 'GATE read-b boss'));
    const stranger = toolsOf(await startOwn(w.strangerId, 'GATE read-s stranger'));
    const own = await toolsOf(leader)('read_aar_pack', { planId: plan });
    expect(own).toContain(INTENT);
    expect(await boss('read_aar_pack', { planId: plan })).toContain(INTENT);
    expect(await stranger('read_aar_pack', { planId: plan })).toContain(
      'is for its leader, or a lead of its leader',
    );
  });
});
