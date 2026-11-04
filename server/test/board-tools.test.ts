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
 * flows of a lead and its worker through the seven card and plan tools, with the refusals a caller
 * handles differently along the way. The rules the tools call are tested once, in
 * board-agent.test.ts. The lesson tools and the owner's /lessons routes get one flow (Medium) and
 * their authorization negatives (High) here, since no other file runs lessons. Run with the compose
 * stack up: see harness.ts.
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
      failure: null,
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
      contextNudgeTokens: 0,
      contextNudged: false,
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
  'mcp__hub__record_lesson',
  'mcp__hub__review_lesson',
];

// A plan row the way the owner makes one: agents write plans through plan_start only.
const newPlanRow = async (user: number, title: string, projectId?: number): Promise<number> => {
  const created = await h.api(user, 'POST', '/api/v1/plans', { title, projectId });
  expect(created.status).toBe(200);
  return Number((created.json as { id: number }).id);
};

type Call = (tool: string, input: Record<string, unknown>) => Promise<ToolText>;

// A backbrief that makes nothing wait (no ambiguities, and no line here asks for one); the backbrief
// gate is backbrief.test.ts's.
const BRIEF = { confirmation: 'Build it', backbrief: 'Write it, then test it', ambiguities: [] };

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
  const project = await h.newProject(user, 'alpha');
  const agent = async (name: string): Promise<number> =>
    h.newAgent(user, { name, tools: ['Read', ...BOARD_TOOLS], projectIds: [project] });
  const [leadId, workerId] = await Promise.all([agent('Lead'), agent('Worker')]);
  await h.newLine(user, await h.newSeat(user, leadId), await h.newSeat(user, workerId));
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
  const [lead, worker] = await Promise.all([
    start(leadId, 'lead run'),
    start(workerId, 'worker run'),
  ]);
  w = { user, workerId, project, lead, worker };
  planId = await newPlanRow(user, 'Pool', project);
});

afterAll(async () => {
  await h.stop();
});

// A queued card, planned and queued by the lead, made by the test that needs it so that it starts
// at the call it proves. The plan is the lead's, made once in beforeAll.
let planId = 0;

const takeCard = async (): Promise<number> => {
  const { workerId, project, lead } = w;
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
  return id;
};

describe('the board tools', () => {
  // Bug caught: a card the lead planned and queued missing from the worker's board, or listed
  // without what it waits on.
  test('a queued card is on the worker board as ready to start', async () => {
    const id = await takeCard();
    const listed = textOf(await w.worker('read_board', {}));
    expect(listed).toContain(`#${id} queued "Build it"`);
    expect(listed).toContain('queued: ready to start');
    expect(listed).not.toContain('parked:');
  });

  // Bug caught: accept wired to the wrong identity, a lead accepting its worker's card, or a refusal
  // that does not say why.
  test('the lead cannot accept its worker card, and is told only the agent card can', async () => {
    const refused = await w.lead('accept_task', { id: await takeCard(), ...BRIEF });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain('Only the agent card');
  });

  // Bug caught: a second accept by the holder starting the card again instead of saying it is held.
  test('the worker accepts its card, and a second accept says it is already accepted', async () => {
    const id = await takeCard();
    const accepted = textOf(await w.worker('accept_task', { id, ...BRIEF }));
    expect(accepted).toContain('now inProgress');
    expect(accepted).toContain('update_task addSteps');
    const again = textOf(await w.worker('accept_task', { id, ...BRIEF }));
    expect(again).toContain('already accepted');
    expect(again).toContain("don't do this card's work");
  });

  // Bug caught: an agent write that never reaches the owner's open board.
  test('an accept reaches the owner board socket with the holding session', async () => {
    const id = await takeCard();
    const board = h.connect(w.user);
    await board.opened;
    await w.worker('accept_task', { id, ...BRIEF });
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
    const id = await takeCard();
    await w.worker('accept_task', { id, ...BRIEF });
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
    const id = await takeCard();
    await worker('accept_task', { id, ...BRIEF });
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
    const id = await takeCard();
    expect(textOf(await w.lead('move_task', { id, to: 'parked' }))).toContain('now parked');
    const at = '2099-01-01T00:00:00.000Z';
    const saved = await w.lead('update_task', { id, trigger: { kind: 'date', at } });
    expect(saved.isError).toBeUndefined();
    expect(textOf(await w.lead('read_task', { id }))).toContain(`Trigger: the time ${at} comes`);
  });

  // Bug caught: a block with no reason accepted.
  test('a block with no reason is refused and says a reason is needed', async () => {
    const id = await takeCard();
    await w.worker('accept_task', { id, ...BRIEF });
    expect(textOf(await w.worker('move_task', { id, to: 'blocked' }))).toContain('needs a reason');
  });
});

describe('lessons', () => {
  const lesson = (fromPlanId: number, n: number): Record<string, unknown> => ({
    class: `Parallel agents with no shared schema diverge (${n})`,
    cause: 'The split came before the schema step',
    appliesWhen: 'Two or more agents write one contract',
    changeTargetKind: 'planQuestion',
    changeTarget: 'Operational: ask for the shared schema before the split',
    endState: 'The question is in the rapid sequence',
    fromPlanId,
  });
  const newPlan = async (title: string): Promise<number> => newPlanRow(w.user, title);
  const idOf = (text: string): number => Number(/Lesson (\d+)/.exec(text)?.[1]);
  const lessonUrl = (id: number): string => `/api/v1/lessons/${id}`;

  // Medium tier. Bug caught: a fourth lesson on one plan stored as pending (the three-lesson
  // default not held); an archive with no reason let through; an archived lesson gone from the
  // owner's reads or read without its reason; an owner edit against a stale version overwriting
  // the lead's review; an agent's lesson write never reaching the owner's open clients.
  test('four lessons on one plan park the fourth, a lead reviews them, the owner applies one', async () => {
    const { user, worker, lead } = w;
    const plan = await newPlan('Reviewed');
    const socket = h.connect(user);
    await socket.opened;
    const recorded: Array<string> = [];
    for (const n of [1, 2, 3, 4])
      recorded.push(textOf(await worker('record_lesson', lesson(plan, n))));
    expect(recorded.map((text) => text.includes('recorded as pending'))).toEqual([
      true,
      true,
      true,
      false,
    ]);
    expect(recorded[3]).toContain(`recorded as parked: plan ${plan} already had 3 lessons`);
    const [kept, archived] = recorded.map(idOf);
    await socket.next(
      (m) => m.kind === 'lesson' && m.row.id === kept && m.row.status === 'pending',
    );
    await socket.close();
    expect(textOf(await lead('review_lesson', {}))).toContain(
      `Lesson ${idOf(recorded[3] ?? '')} (parked`,
    );

    const bare = await lead('review_lesson', { lessonId: archived, status: 'archived' });
    expect(textOf(bare)).toContain('needs a reason');
    await lead('review_lesson', { lessonId: archived, status: 'archived', reason: 'An instance' });
    expect(textOf(await lead('review_lesson', { lessonId: kept, status: 'approved' }))).toContain(
      `Lesson ${kept} is now approved`,
    );
    const read = await h.api(user, 'GET', lessonUrl(archived ?? 0));
    expect(read.json).toMatchObject({
      status: 'archived',
      statusReason: 'An instance',
      fromPlanId: plan,
    });
    const listed = await h.api(user, 'GET', `/api/v1/lessons?plan=${plan}&status=archived`);
    expect(listed.json.map((row: { id: number }) => row.id)).toEqual([archived]);

    const approved = await h.api(user, 'GET', lessonUrl(kept ?? 0));
    expect(approved.json).toMatchObject({ reviewedByKind: 'agent', version: 2 });
    const stale = await h.api(user, 'PATCH', lessonUrl(kept ?? 0), {
      version: 1,
      status: 'applied',
    });
    expect(stale.status).toBe(409);
    expect(stale.json.current).toMatchObject({ id: kept, status: 'approved', version: 2 });
    const applied = await h.api(user, 'PATCH', lessonUrl(kept ?? 0), {
      version: 2,
      status: 'applied',
    });
    expect(applied.json).toMatchObject({ status: 'applied', reviewedByKind: 'owner', version: 3 });
  });

  // High tier (authorization). Bug caught: an agent reviewing a lesson whose writer it does not
  // lead (here the worker reviewing its own lead's), so a writer's report can bury the lesson; or
  // another user reading or moving the owner's lesson through /lessons/:id.
  test('a lesson is refused to an agent that does not lead its writer, and to another user', async () => {
    const plan = await newPlan('Led');
    const id = idOf(textOf(await w.lead('record_lesson', lesson(plan, 1))));
    const refused = await w.worker('review_lesson', { lessonId: id, status: 'approved' });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain('written by an agent you lead');
    const stranger = await h.newUser();
    expect((await h.api(stranger, 'GET', lessonUrl(id))).status).toBe(404);
    const moved = await h.api(stranger, 'PATCH', lessonUrl(id), { version: 1, status: 'approved' });
    expect(moved.status).toBe(404);
    expect((await h.api(w.user, 'GET', lessonUrl(id))).json).toMatchObject({
      status: 'pending',
      version: 1,
    });
  });
});

describe('the retired create_plan tool', () => {
  const RETIRED = 'mcp__hub__create_plan';

  // An agent saved before the tool was removed, stored as the old endpoint stored it.
  const oldAgent = async (name: string): Promise<number> => {
    const { default: Agent } = await import('../database/models/Agent');
    const { default: AgentProject } = await import('../database/models/AgentProject');
    const agent = await Agent.create({
      userId: w.user,
      name,
      definition: `You are ${name}.`,
      defaultModel: 'haiku',
      defaultEffort: 'low',
      tools: ['Read', RETIRED, 'mcp__hub__create_task'],
    });
    await AgentProject.create({ agentId: agent.id, projectId: w.project, userId: w.user });
    return agent.id;
  };

  // High tier (data integrity: stored lists the owner has not cleaned yet). Bug caught: a stored
  // create_plan reaching a launch (as an unknown SDK tool, or a served hub tool), failing the
  // agent's read, or being accepted again on a save.
  test('an agent row holding it reads and launches without it, and a write naming it is refused with plan_start', async () => {
    const agentId = await oldAgent('Old');
    const socket = h.connect(w.user);
    await socket.opened;
    socket.send({ type: 'send', agentId, projectId: w.project, text: 'old agent run' });
    let run: (typeof runs)[number] | undefined;
    for (let waited = 0; run === undefined && waited < 5000; waited += 5) {
      run = runs.find((candidate) => candidate.prompt === 'old agent run');
      if (run === undefined) await Bun.sleep(5);
    }
    await socket.close();
    expect(run?.options.tools).toContain('Read');
    expect(run?.options.tools).not.toContain(RETIRED);
    expect(run?.options.hubTools?.names).toContain('mcp__hub__create_task');
    expect(run?.options.hubTools?.names).not.toContain(RETIRED);

    const read = await h.api(w.user, 'GET', `/api/v1/agents/${agentId}`);
    expect(read.status).toBe(200);
    expect(read.json.tools).toEqual(['Read', 'mcp__hub__create_task']);

    const body = {
      name: 'Old',
      definition: 'You are Old.',
      defaultModel: 'haiku',
      defaultEffort: 'low',
      tools: ['Read', RETIRED],
      ruleIds: [],
      runbookIds: [],
      roleIds: [],
      excludedRuleIds: [],
      excludedRunbookIds: [],
      projectIds: [w.project],
    };
    const refused = await h.api(w.user, 'PUT', `/api/v1/agents/${agentId}`, body);
    expect(refused.status).toBe(400);
    expect(refused.text).toContain('plan_start');
  });

  // High tier (data integrity). Bug caught: a pending change or a history snapshot made while the
  // tool existed failing to load, or approving it putting the retired name back on the agent.
  test('a change that holds it reads without it, and approving it does not write it back', async () => {
    const agentId = await oldAgent('Changed');
    const { default: LibraryChange } = await import('../database/models/LibraryChange');
    const fields = {
      name: 'Changed',
      description: null,
      definition: `You are Changed.`,
      defaultModel: 'haiku',
      defaultEffort: 'low',
      tools: ['Read', RETIRED, 'mcp__hub__create_task'],
      roleIds: [],
      ruleIds: [],
      runbookIds: [],
      projectIds: [w.project],
      excludedRuleIds: [],
      excludedRunbookIds: [],
      defaultWatch: 'task',
      boardScope: 'reach',
    };
    const change = await LibraryChange.create({
      userId: w.user,
      kind: 'agent',
      operation: 'update',
      targetId: agentId,
      base: fields,
      proposed: { ...fields, tools: ['Grep', 'Read', RETIRED, 'mcp__hub__create_task'] },
      changedFields: ['tools'],
      reason: 'Add Grep',
    });
    const detail = await h.api(w.user, 'GET', `/api/v1/library-changes/${change.id}`);
    expect(detail.status).toBe(200);
    expect(detail.json.base.tools).toEqual(['Read', 'mcp__hub__create_task']);
    expect(detail.json.proposed.tools).toEqual(['Grep', 'Read', 'mcp__hub__create_task']);
    const approved = await h.api(w.user, 'POST', `/api/v1/library-changes/${change.id}/approve`);
    expect(approved.status).toBe(200);
    const { sequelize } = await import('../database/models');
    const [stored] = await sequelize.query<{ tools: Array<string> }>(
      `SELECT "tools" FROM "agents" WHERE "id" = ${agentId}`,
      { type: 'SELECT' as never },
    );
    expect(stored?.tools).toEqual(['Grep', 'Read', 'mcp__hub__create_task']);
  });
});
