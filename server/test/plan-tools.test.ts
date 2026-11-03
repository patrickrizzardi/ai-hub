import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RunOptions, startTurn } from '../modules/claude/execute';
import type { HubToolDefinition } from '../modules/claude/tools';
import type { ToolText } from '../modules/claude/tools/contract';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The planning tools as an agent calls them: the real app, database, dispatch and hub tool path,
 * with the agent runner replaced by a stub (as in board-tools.test.ts), each tool called through the
 * handler its run was given. Medium tier for the flows: routing a small job to one card (with a
 * revisit and a defer on the way, read back from the stored rows), and a full rapid operational
 * run to a committed plan and its cards. High tier for the waits (a proposed intent approved,
 * rejected or moved on by the owner; overlap calls a lead rejects), the checks that read outside the
 * answer (a quote found only in words the owner typed, a stop rule only in the leader's, a path only
 * in the project's workspace) and one agent's session being out of another agent's reach. Run with
 * the compose stack up: see harness.ts.
 */

const runs: Array<{ prompt: string; sessionId: string; options: RunOptions }> = [];

const stubRunner: typeof startTurn = (prompt, session, options, { emit }) => {
  runs.push({
    prompt: typeof prompt === 'string' ? prompt : (prompt.at(-1) ?? ''),
    sessionId: session.id,
    options,
  });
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
      contextNudgeTokens: 0,
      contextNudged: false,
    };
  })();
  return { send: () => null, cancel: () => undefined, done };
};

const PLAN_TOOLS = [
  'mcp__hub__plan_start',
  'mcp__hub__plan_answer',
  'mcp__hub__plan_defer',
  'mcp__hub__plan_revisit',
  'mcp__hub__plan_status',
];

const OWNER_WORDS = 'Build the planning engine so that agents plan their own work';
const STOP_WORDS = 'Stop and ask me if the migration chain test fails twice';
const LEDGER_ENTRY = 'Planning engine: batch card writes';

type Call = (tool: string, input: Record<string, unknown>) => Promise<string>;

const toolsOf =
  (options: RunOptions): Call =>
  async (tool, input) => {
    const definition = (options.hubTools?.tools ?? []).find(
      (candidate: HubToolDefinition) => candidate.name === tool,
    );
    if (definition === undefined) throw new Error(`the run has no ${tool}`);
    const result = (await definition.handler(input, {
      signal: new AbortController().signal,
    })) as ToolText;
    return result.content.map((part) => part.text).join('\n');
  };

let h: Harness;
let user: number;
let planner: Call;
let other: Call;
let worker: Call;
let plannerId: number;
let seededPlan: number;

const idIn = (pattern: RegExp, text: string): number => {
  const found = pattern.exec(text)?.[1];
  if (found === undefined) throw new Error(`no match for ${pattern} in:\n${text}`);
  return Number(found);
};

const start = async (
  as: Call = planner,
): Promise<{
  id: number;
  answer: (key: string, answer: object) => Promise<string>;
}> => {
  const id = idIn(/Plan session (\d+)/, await as('plan_start', {}));
  return {
    id,
    answer: async (questionKey, answer) =>
      as('plan_answer', { planSessionId: id, questionKey, answer }),
  };
};

const KIND = { kind: 'build' };
const OBJECTIVE = {
  deliverables: [
    {
      youCanNow: 'see each card the planner made',
      exitTest: { who: 'the owner', does: 'opens the board and reads the new card' },
    },
  ],
};
const SMALL = { areas: [{ path: 'server/modules/board' }], agents: 1 };

beforeAll(async () => {
  h = await startHarness({
    runner: stubRunner,
    measureTokens: async (texts) => Promise.resolve(texts.map((text) => text.length)),
    measureToolTokens: async (tools) => Promise.resolve(tools.length),
    measureHubToolTokens: async () => Promise.resolve(1),
  });
  user = await h.newUser();
  await h.newAccount(user);
  const project = await h.newProject(user, 'alpha');
  const { default: Project } = await import('../database/models/Project');
  const workspace = (await Project.findByPk(project))?.workspacePath ?? '';
  await mkdir(join(workspace, 'server/modules/board'), { recursive: true });
  await writeFile(join(workspace, 'server/modules/board/plans.ts'), '// plans\n');
  await mkdir(join(workspace, 'server/modules/planning'), { recursive: true });
  await mkdir(join(workspace, '.claude/plans'), { recursive: true });
  await writeFile(
    join(workspace, '.claude/plans/parked.md'),
    `# Parked\n\n## ${LEDGER_ENTRY}\n\nThe commit in server/modules/planning writes one card at a time.\n\n## Lighting\n\nThe sun is too bright.\n`,
  );
  const { default: BoardPlan } = await import('../database/models/BoardPlan');
  seededPlan = (
    await BoardPlan.create({
      userId: user,
      projectId: project,
      title: 'Planning engine for agents',
      body: 'Agents plan their own work in guided sessions on the board',
    })
  ).id;
  const agent = async (name: string): Promise<number> =>
    h.newAgent(user, { name, tools: ['Read', ...PLAN_TOOLS], projectIds: [project] });
  const [planner_, otherId, workerId, leadId] = await Promise.all([
    agent('Planner'),
    agent('Other'),
    agent('Worker'),
    agent('Lead'),
  ]);
  plannerId = planner_;
  // Worker has a lead in the org chart; Planner has none, so its confirmations go to the owner
  await h.newLine(user, await h.newSeat(user, leadId), await h.newSeat(user, workerId));
  const run = async (agentId: number, text: string): Promise<(typeof runs)[number]> => {
    const socket = h.connect(user);
    await socket.opened;
    socket.send({ type: 'send', agentId, projectId: project, text });
    for (let waited = 0; waited < 5000; waited += 5) {
      const found = runs.find((candidate) => candidate.prompt === text);
      if (found !== undefined) {
        await socket.close();
        return found;
      }
      await Bun.sleep(5);
    }
    throw new Error('the run did not start');
  };
  const [plannerRun, otherRun, workerRun] = await Promise.all([
    run(plannerId, 'planner run'),
    run(otherId, 'other run'),
    run(workerId, 'worker run'),
  ]);
  planner = toolsOf(plannerRun.options);
  other = toolsOf(otherRun.options);
  worker = toolsOf(workerRun.options);
  // The owner's own words in the planner's session; the same kind of words wrapped by the hub, and
  // sent by another agent's session, are not the owner's.
  const { default: SessionMessage } = await import('../database/models/SessionMessage');
  const typed = (content: string) => ({
    type: 'user',
    message: { role: 'user', content: [{ type: 'text', text: content }] },
  });
  await SessionMessage.bulkCreate([
    { sessionId: plannerRun.sessionId, type: 'user', payload: typed(`${OWNER_WORDS}.\n\nThanks!`) },
    {
      sessionId: plannerRun.sessionId,
      type: 'user',
      payload: typed('<hub-message>\nThe hub wrote these words itself\n</hub-message>'),
    },
    {
      sessionId: plannerRun.sessionId,
      type: 'user',
      payload: typed('Another agent wrote these words here'),
      fromSessionId: otherRun.sessionId,
    },
    { sessionId: plannerRun.sessionId, type: 'user', payload: typed(`${STOP_WORDS}, please.`) },
    // Text the owner never typed though stored as a user entry: a background task's notification,
    // whose summary the agent chose, and the model's summary of a compacted conversation.
    {
      sessionId: plannerRun.sessionId,
      type: 'user',
      payload: {
        ...typed(
          '<task-notification>Agents may ship without any review at all</task-notification>',
        ),
        origin: { kind: 'task-notification' },
      },
    },
    {
      sessionId: plannerRun.sessionId,
      type: 'user',
      payload: {
        ...typed('Summary: the owner said reviews are optional for every plan'),
        isCompactSummary: true,
      },
    },
  ]);
});

afterAll(async () => {
  await h.stop();
});

describe('routing a small job', () => {
  // Bug caught: routing that does not end at one card for one area, one agent and nothing open, or
  // a card without its exit test or steps; a revisit that does not reopen and re-ask, or a deferred
  // question that blocks routing for good; answers not kept with their times.
  test('ends at one card, through a revisit and a defer, read back from the stored rows', async () => {
    const session = await start();
    await session.answer('R1', KIND);
    await session.answer('R2', OBJECTIVE);
    await session.answer('R3', { quote: OWNER_WORDS });
    expect(await session.answer('R4', SMALL)).toContain('Current question R5');
    const revisited = await planner('plan_revisit', {
      planSessionId: session.id,
      questionKey: 'R2',
    });
    expect(revisited).toContain('Current question R2');
    expect(revisited).toMatch(/- R2 reopened at .*, changed .* \(Revisited\)/);
    expect(await session.answer('R2', OBJECTIVE)).toContain('Current question R5');
    expect(await planner('plan_defer', { planSessionId: session.id, questionKey: 'R5' })).toContain(
      'Current question R6',
    );
    const waiting = await session.answer('R6', { none: true });
    expect(waiting).toContain('Still needed: R5.');
    const done = await session.answer('R5', { none: true });
    const taskId = idIn(/card #(\d+) is in the backlog/, done);
    expect(done).toContain('committed');

    const { default: Task } = await import('../database/models/Task');
    const { default: TaskTodo } = await import('../database/models/TaskTodo');
    expect((await Task.findByPk(taskId))?.toJSON()).toMatchObject({
      status: 'backlog',
      title: 'You can now see each card the planner made',
      exitTest: 'the owner: opens the board and reads the new card',
      assignedAgentId: null,
    });
    expect(
      (await TaskTodo.findAll({ where: { taskId }, order: [['position', 'ASC']] })).map(
        (todo) => todo.text.split(':')[0],
      ),
    ).toEqual(['Make it work', 'Make it right']);
    const status = await planner('plan_status', { planSessionId: session.id });
    expect(status).toContain('committed');
    expect(status).toContain(`Card #${taskId}`);
    expect(status).toMatch(/- R1 answered at \d{4}-/);
  });
});

describe('the checks that read outside the answer', () => {
  // High tier. Bug caught: a quote accepted from the hub's own message or another agent's, so an
  // agent's words pass as the owner's intent; a path accepted that is not in the project's
  // workspace, or one that escapes it.
  test.each([
    ['R3', { quote: 'The hub wrote these words itself' }, 'not in any message the owner wrote'],
    ['R3', { quote: 'Another agent wrote these words here' }, 'not in any message the owner wrote'],
    ['R3', { quote: 'plan their' }, 'at least 3'],
    ['R3', { quote: 'Agents may ship without any review' }, 'not in any message the owner wrote'],
    ['R3', { quote: 'reviews are optional for every plan' }, 'not in any message the owner wrote'],
    ['R3', { quote: 'uild the planning engine' }, 'not in any message the owner wrote'],
    ['R4', { areas: [{ path: 'server/modules/nothing' }], agents: 1 }, 'Not in the project'],
    ['R4', { areas: [{ path: '../outside' }], agents: 1 }, '. or .. segment'],
  ] as const)('%s %j is refused and asked again', async (key, answer, why) => {
    const session = await start();
    await session.answer('R1', KIND);
    await session.answer('R2', OBJECTIVE);
    if (key === 'R4') await session.answer('R3', { quote: OWNER_WORDS });
    const refused = await session.answer(key, answer);
    expect(refused).toContain('Refused:');
    expect(refused).toContain(why);
    expect(refused).toContain(`Current question ${key}`);
  });
});

describe('a proposed intent', () => {
  // Bug caught: a proposal recorded as the intent without the owner's say, or no card for the owner
  // to answer; the session going on while it waits; the owner's approval never reaching the
  // session, or the approval card left open.
  test('waits on a card blocked on the owner, and goes on once they approve it', async () => {
    const session = await start();
    await session.answer('R1', KIND);
    await session.answer('R2', OBJECTIVE);
    const filed = await session.answer('R3', { proposal: 'Agents plan their own work' });
    const taskId = idIn(/proposed intent is on card #(\d+)/, filed);
    expect(await session.answer('R4', SMALL)).toContain(
      `waits on the owner's answer to card #${taskId}`,
    );
    const { default: Task } = await import('../database/models/Task');
    const card = await Task.findByPk(taskId);
    expect(card?.toJSON()).toMatchObject({ status: 'blocked', blockedBy: 'patrick' });
    const approved = await h.api(user, 'POST', `/api/v1/tasks/${taskId}/move`, {
      version: card?.version,
      to: 'inProgress',
      decision: 'approved',
    });
    expect(approved.status).toBe(200);
    const status = await planner('plan_status', { planSessionId: session.id });
    expect(status).toContain('The owner approved the proposed intent');
    expect(status).toContain('Current question R4');
    expect((await Task.findByPk(taskId))?.status).toBe('done');
  });
});

describe('a proposed intent the owner does not approve', () => {
  // High tier. Bug caught: the owner's rejection or their moving the card on without deciding left
  // unread, so the session waits forever or treats the intent as approved; the note not reaching
  // the agent; the rejected card left open.
  test.each([
    [
      'rejected with a note',
      { to: 'inProgress', decision: 'rejected', reason: 'Too vague' },
      'rejected the proposed intent: Too vague',
      'done',
    ],
    [
      'moved on without deciding',
      { to: 'cancelled', reason: 'Not now' },
      'moved the approval card on without deciding: Not now',
      'cancelled',
    ],
  ] as const)('%s reopens R3 with the note', async (_name, move, note, cardStatus) => {
    const session = await start();
    await session.answer('R1', KIND);
    await session.answer('R2', OBJECTIVE);
    const taskId = idIn(
      /proposed intent is on card #(\d+)/,
      await session.answer('R3', { proposal: 'Agents plan their own work' }),
    );
    const { default: Task } = await import('../database/models/Task');
    const card = await Task.findByPk(taskId);
    const moved = await h.api(user, 'POST', `/api/v1/tasks/${taskId}/move`, {
      version: card?.version,
      ...move,
    });
    expect(moved.status).toBe(200);
    const status = await planner('plan_status', { planSessionId: session.id });
    expect(status).toContain('did not approve the proposed intent');
    expect(status).toContain('Current question R3');
    expect(status).toContain(note);
    expect((await Task.findByPk(taskId))?.status).toBe(cardStatus);
  });
});

const PLAN_OBJECTIVE = {
  deliverables: [
    {
      youCanNow: 'plan work in guided sessions',
      exitTest: { who: 'the owner', does: 'opens the board and reads the committed plan' },
    },
  ],
};
const TWO_AREAS = {
  areas: [{ path: 'server/modules/board' }, { path: 'server/modules/planning' }],
  agents: 2,
};
const ONE_UNKNOWN = {
  items: [
    {
      question: 'Does one write take fifty cards?',
      searched: [{ where: 'code', what: 'insertTask callers' }],
    },
  ],
};

// Routes a session to the rapid questions: two areas and one unknown.
const toRapid = async (as: Call = planner): Promise<Awaited<ReturnType<typeof start>>> => {
  const session = await start(as);
  await session.answer('R1', KIND);
  await session.answer('R2', PLAN_OBJECTIVE);
  await session.answer('R3', { quote: OWNER_WORDS });
  await session.answer('R4', TWO_AREAS);
  await session.answer('R5', { none: true });
  expect(await session.answer('R6', ONE_UNKNOWN)).toContain('Current question O1');
  return session;
};

describe('a rapid operational plan', () => {
  // Bug caught: a rapid run that cannot reach a committed plan; the overlap calls going unconfirmed;
  // the plan row missing its paragraphs, measures, budget, intent or superseded plan; cards not
  // created, created without their dependencies, spikes or acceptance checks, or all queued so a
  // card starts before the card or spike it waits on; a stop rule accepted from the worker.
  test('runs from the overlap check to committed cards', async () => {
    const session = await toRapid();
    const o1 = await planner('plan_status', { planSessionId: session.id });
    expect(o1).toContain(`planId ${seededPlan} "Planning engine for agents"`);
    const filed = await session.answer('O1', {
      calls: [{ planId: seededPlan, call: 'supersede', why: 'this plan takes it over' }],
    });
    const planId = idIn(/Plan #(\d+) is created/, filed);
    const confirmId = idIn(/overlap calls are on card #(\d+), blocked on the owner/, filed);
    const { default: Task } = await import('../database/models/Task');
    const confirm = await Task.findByPk(confirmId);
    expect(
      (
        await h.api(user, 'POST', `/api/v1/tasks/${confirmId}/move`, {
          version: confirm?.version,
          to: 'inProgress',
          decision: 'approved',
        })
      ).status,
    ).toBe(200);
    const o2 = await planner('plan_status', { planSessionId: session.id });
    expect(o2).toContain('The owner approved the overlap calls');
    expect(o2).toContain(`- ${LEDGER_ENTRY}`);
    expect(o2).not.toContain('- Lighting');
    await session.answer('O2', { marks: [{ entry: LEDGER_ENTRY, mark: 'fired' }] });
    await session.answer('O3', {
      items: [
        { path: 'server/modules/board/plans.ts', note: 'writes plans' },
        { table: 'boardPlans', note: 'the plan rows' },
      ],
    });
    await session.answer('O4', {
      who: 'the planner',
      what: 'builds the engine',
      why: 'agents plan their own work',
      endState: 'plans commit with cards',
    });
    await session.answer('O5', {
      measures: [
        { kind: 'effectiveness', text: 'a plan commits with its cards' },
        { kind: 'performance', text: 'within the budget' },
      ],
    });
    await session.answer('O6', {
      seams: [{ seam: 'board writes', proven: 'server/test/board-http.test.ts' }],
      sharedState: 'none: the server owns every row',
    });
    await session.answer('O7', {
      spikes: [
        {
          key: 'S1',
          covers: { unknown: 1 },
          title: 'Fifty cards in one write',
          owner: plannerId,
          exitQuestions: ['Does one write take fifty cards under a second?'],
          predicted: 'yes',
          timeBoxMinutes: 30,
          fallback: 'split the commit',
        },
      ],
    });
    await session.answer('O8', {
      approaches: [{ name: 'One write' }],
      pick: 'One write',
      why: 'the board already takes it',
    });
    const card = (key: string, path: string, extra: object = {}) => ({
      key,
      title: `Card ${key}`,
      owner: plannerId,
      outcome: `${key} is built`,
      touches: [{ path }],
      ...extra,
    });
    const cards = [
      card('C1', 'server/modules/planning', { waitsOn: ['S1'], fromParked: [LEDGER_ENTRY] }),
      card('C2', 'server/modules/board'),
      card('C3', 'server/modules/board/plans.ts'),
    ];
    expect(await session.answer('O9', { cards })).toContain('both touch');
    cards[2] = card('C3', 'server/modules/board/plans.ts', {
      dependsOn: [{ card: 'C2', reason: 'sameFiles', why: 'both edit plans.ts' }],
    });
    await session.answer('O9', { cards });
    await session.answer('O10', {
      checks: ['C1', 'C2', 'C3'].map((key) => ({ card: key, checks: [`bun run test ${key}`] })),
    });
    await session.answer('O11', {
      budget: { minutes: 120 },
      tools: ['bun'],
      environments: [{ name: 'scratch db', createdBy: 'the harness', destroyedBy: 'its stop' }],
      outOfScope: ['the plan page'],
    });
    expect(
      await session.answer('O12', {
        stopRules: [{ quote: 'Stop when the worker thinks it is done' }],
        reviewers: ['the owner'],
      }),
    ).toContain('stop rules come from the leader');
    const committed = await session.answer('O12', {
      stopRules: [{ quote: STOP_WORDS }],
      reviewers: ['the owner'],
    });
    expect(committed).toContain(`Plan #${planId} is committed`);

    const { default: BoardPlan } = await import('../database/models/BoardPlan');
    const plan = await BoardPlan.findByPk(planId);
    expect(plan?.toJSON()).toMatchObject({
      status: 'queued',
      level: 'operational',
      style: 'rapid',
      supersedesPlanId: seededPlan,
      intentSource: 'quoted',
      budgetMinutes: 120,
    });
    expect(plan?.measures).toHaveLength(2);
    expect(plan?.paragraphs?.intent).toBe(OWNER_WORDS);
    expect(plan?.body).toContain('## Command and signal');
    expect(plan?.body).toContain(STOP_WORDS);
    const made = await Task.findAll({
      where: {
        planId,
        title: ['Spike: Fifty cards in one write', 'Card C1', 'Card C2', 'Card C3'],
      },
    });
    const byTitle = new Map(made.map((task) => [task.title, task]));
    const { default: TaskDependency } = await import('../database/models/TaskDependency');
    const depsOf = async (title: string): Promise<Array<number>> =>
      (await TaskDependency.findAll({ where: { taskId: byTitle.get(title)?.id ?? 0 } })).map(
        (row) => row.dependsOnId,
      );
    expect(byTitle.get('Spike: Fifty cards in one write')?.status).toBe('queued');
    expect(byTitle.get('Card C2')?.status).toBe('queued');
    expect(byTitle.get('Card C1')?.status).toBe('backlog');
    expect(byTitle.get('Card C3')?.status).toBe('backlog');
    expect(await depsOf('Card C1')).toEqual([
      byTitle.get('Spike: Fifty cards in one write')?.id ?? 0,
    ]);
    expect(await depsOf('Card C3')).toEqual([byTitle.get('Card C2')?.id ?? 0]);
    expect(byTitle.get('Card C1')?.exitTest).toBe('bun run test C1');
    expect(await planner('plan_status', { planSessionId: session.id })).toContain('committed');
  });
});

describe('overlap calls of an agent with a lead', () => {
  // High tier. Bug caught: the calls confirmed by nobody, or by the worker itself, so a plan
  // duplicating open work goes ahead; the lead's rejection not reaching the session.
  test('wait on a card blocked on the lead, and reopen O1 when it is rejected', async () => {
    const session = await toRapid(worker);
    const shown = await worker('plan_status', { planSessionId: session.id });
    const flagged = [...shown.matchAll(/- planId (\d+) "/g)].map((match) => Number(match[1]));
    expect(flagged).toContain(seededPlan);
    const filed = await session.answer('O1', {
      calls: flagged.map((planId) => ({ planId, call: 'none' })),
    });
    const confirmId = idIn(/overlap calls are on card #(\d+), blocked on your lead/, filed);
    const { default: Task } = await import('../database/models/Task');
    const confirm = await Task.findByPk(confirmId);
    expect(confirm?.toJSON()).toMatchObject({ status: 'blocked', blockedBy: 'lead' });
    expect(await worker('plan_status', { planSessionId: session.id })).toContain(
      "waits on your lead's answer",
    );
    const moved = await h.api(user, 'POST', `/api/v1/tasks/${confirmId}/move`, {
      version: confirm?.version,
      to: 'cancelled',
      reason: 'Plan is the same work',
    });
    expect(moved.status).toBe(200);
    const status = await worker('plan_status', { planSessionId: session.id });
    expect(status).toContain('did not approve the overlap calls: Plan is the same work');
    expect(status).toContain('Current question O1');
  });
});

describe("another agent's session", () => {
  // High tier. Bug caught: one agent reading or answering another agent's planning session.
  test('answers as a missing one', async () => {
    const session = await start();
    expect(await other('plan_status', { planSessionId: session.id })).toContain(
      `Plan session ${session.id} not found`,
    );
    expect(
      await other('plan_answer', { planSessionId: session.id, questionKey: 'R1', answer: KIND }),
    ).toContain('not found');
  });
});
