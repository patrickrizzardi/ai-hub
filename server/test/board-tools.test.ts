import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { RunOptions, startTurn } from '../modules/claude/execute';
import type { HubToolDefinition } from '../modules/claude/tools';
import type { ToolText } from '../modules/claude/tools/contract';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The board's hub tools as an agent calls them: the real app, database, dispatch and hub tool path,
 * with the agent runner replaced by a stub (harness.ts, as in hub-tools.test.ts), each tool called
 * through the handler its run was given, bound to the session that run belongs to. Medium tier: two
 * flows of a lead and its worker through the seven tools, with the refusals a caller handles
 * differently along the way. The rules the tools call are tested once, in board-agent.test.ts. Run
 * with the compose stack up: see harness.ts.
 */

const runs: Array<{ prompt: string; options: RunOptions }> = [];

const stubRunner: typeof startTurn = (prompt, session, options, { emit }) => {
  runs.push({ prompt: typeof prompt === 'string' ? prompt : (prompt.at(-1) ?? ''), options });
  const tokens = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 };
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
      blocks: [{ kind: 'answer' as const, text: 'ok' }],
      resultUuid: crypto.randomUUID(),
      isError: false,
      cancelled: false,
      terminalReason: null,
      turnUsd: 0,
      totalUsd: 0,
      tokens,
      durationMs: 0,
      stalled: false,
      contextUsed: 10,
      contextMax: 200_000,
      undelivered: [],
      systemPrompt: [],
    };
  })();
  return { send: () => null, cancel: () => undefined, done };
};

let h: Harness;

const BOARD_TOOLS = [
  'mcp__hub__read_board',
  'mcp__hub__read_task',
  'mcp__hub__accept_task',
  'mcp__hub__move_task',
  'mcp__hub__update_task',
  'mcp__hub__create_task',
  'mcp__hub__create_plan',
];

type Call = (tool: string, input: Record<string, unknown>) => Promise<ToolText>;

const textOf = (result: ToolText): string => result.content.map((part) => part.text).join('\n');

const toolsOf =
  (options: RunOptions): Call =>
  async (tool, input) => {
    const definition = (options.hubTools?.tools ?? []).find(
      (candidate: HubToolDefinition) => candidate.name === tool,
    );
    if (definition === undefined) throw new Error(`the run has no ${tool}`);
    return (await definition.handler(input, { signal: new AbortController().signal })) as ToolText;
  };

interface World {
  user: number;
  workerId: number;
  project: number;
  lead: Call;
  worker: Call;
}

let w: World;

beforeAll(async () => {
  h = await startHarness({
    runner: stubRunner,
    measureTokens: async (texts) => Promise.resolve(texts.map((text) => text.length)),
    measureToolTokens: async (tools) => Promise.resolve(tools.length),
    measureHubToolTokens: async () => Promise.resolve(1),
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
  const start = async (agentId: number, text: string): Promise<Call> => {
    const socket = h.connect(user);
    await socket.opened;
    socket.send({ type: 'send', agentId, projectId: project, text });
    for (let waited = 0; waited < 5000; waited += 5) {
      const run = runs.find((candidate) => candidate.prompt === text);
      if (run !== undefined) {
        await socket.close();
        return toolsOf(run.options);
      }
      await Bun.sleep(5);
    }
    throw new Error('the run did not start');
  };
  w = {
    user,
    workerId,
    project,
    lead: await start(leadId, 'lead run'),
    worker: await start(workerId, 'worker run'),
  };
  await seedQueuedCards();
}, 120_000);

afterAll(async () => {
  await h.stop();
}, 60_000);

// One queued card per test that needs one, planned and queued by the lead in beforeAll, so a test
// starts at the call it proves.
const POOL = 8;
const queuedCards: Array<number> = [];

const seedQueuedCards = async (): Promise<void> => {
  const { workerId, project, lead } = w;
  const plan = textOf(await lead('create_plan', { title: 'Pool', projectId: project }));
  const planId = Number(/Plan (\d+)/.exec(plan)?.[1]);
  for (let index = 0; index < POOL; index += 1) {
    const made = textOf(
      await lead('create_task', {
        title: 'Build it',
        planId,
        projectId: project,
        assignedAgentId: workerId,
        exitTest: 'it runs',
      }),
    );
    const id = Number(/#(\d+)/.exec(made)?.[1]);
    await lead('move_task', { id, to: 'queued' });
    queuedCards.push(id);
  }
};

const takeCard = (): number => {
  const id = queuedCards.pop();
  if (id === undefined) throw new Error('the queued cards ran out: raise POOL');
  return id;
};

describe('the board tools', () => {
  // Bug caught: a card the lead planned and queued missing from the worker's board, or listed
  // without what it waits on.
  test('a queued card is on the worker board as ready to start', async () => {
    const id = takeCard();
    const listed = textOf(await w.worker('read_board', {}));
    expect(listed).toContain(`#${id} queued "Build it"`);
    expect(listed).toContain('queued: ready to start');
    expect(listed).not.toContain('parked:');
  });

  // Bug caught: accept wired to the wrong identity, a lead accepting its worker's card, or a refusal
  // that does not say why.
  test('the lead cannot accept its worker card, and is told only the agent card can', async () => {
    const refused = await w.lead('accept_task', { id: takeCard() });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain('Only the agent card');
  });

  // Bug caught: a second accept by the holder starting the card again instead of saying it is held.
  test('the worker accepts its card, and a second accept says it is already accepted', async () => {
    const id = takeCard();
    const accepted = textOf(await w.worker('accept_task', { id }));
    expect(accepted).toContain('now inProgress');
    expect(accepted).toContain('update_task addSteps');
    const again = textOf(await w.worker('accept_task', { id }));
    expect(again).toContain('already accepted');
    expect(again).toContain("don't do this card's work");
  });

  // Bug caught: an agent write that never reaches the owner's open board.
  test('an accept reaches the owner board socket with the holding session', async () => {
    const id = takeCard();
    const board = h.connect(w.user);
    await board.opened;
    await w.worker('accept_task', { id });
    const frame = await board.next(
      (message) =>
        message.type === 'rowUpdated' &&
        message.kind === 'task' &&
        message.row.id === id &&
        message.row.status === 'inProgress',
    );
    expect(frame.row.acceptedSessionId).not.toBeNull();
    await board.close();
  });

  // Bug caught: finishing a card as the wrong actor, or the board and the history not showing it.
  test('the worker finishes its card: the board counts it and the history names the worker', async () => {
    const id = takeCard();
    await w.worker('accept_task', { id });
    await w.worker('update_task', { id, addSteps: ['do it'] });
    expect(textOf(await w.worker('move_task', { id, to: 'done' }))).toContain('now done');
    expect(textOf(await w.worker('read_board', {}))).toContain(
      'done or cancelled cards not listed',
    );
    expect(textOf(await w.worker('read_task', { id }))).toContain('inProgress to done by Worker');
  });

  // Bug caught: a notes edit that overwrites a newer one without sending the current text back.
  test('a worker edit against a stale version is refused with the owner current notes', async () => {
    const { user, worker } = w;
    const id = takeCard();
    await worker('accept_task', { id });
    const version = Number(/Version: (\d+)/.exec(textOf(await worker('read_task', { id })))?.[1]);
    const ownerEdit = await h.api(user, 'PATCH', `/api/v1/tasks/${id}`, {
      version,
      notes: 'owner was here',
    });
    expect(ownerEdit.status).toBe(200);
    const stale = await worker('update_task', { id, version, notes: 'worker notes' });
    expect(stale.isError).toBe(true);
    expect(textOf(stale)).toContain('owner was here');
    expect(textOf(stale)).toContain(`version ${ownerEdit.json.version}`);
  });

  // Bug caught: update_task's input dropping a date trigger (the tool's schema not carrying it),
  // or the seen-card rule of cardDone refusing a trigger that names no card.
  test('a lead parks its worker card on a date with update_task, and read_task shows it', async () => {
    const id = takeCard();
    expect(textOf(await w.lead('move_task', { id, to: 'parked' }))).toContain('now parked');
    const at = '2099-01-01T00:00:00.000Z';
    const saved = await w.lead('update_task', { id, trigger: { kind: 'date', at } });
    expect(saved.isError).toBeUndefined();
    expect(textOf(await w.lead('read_task', { id }))).toContain(`Trigger: the time ${at} comes`);
  });

  // Bug caught: a block with no reason accepted.
  test('a block with no reason is refused and says a reason is needed', async () => {
    const id = takeCard();
    await w.worker('accept_task', { id });
    expect(textOf(await w.worker('move_task', { id, to: 'blocked' }))).toContain('needs a reason');
  });
});
