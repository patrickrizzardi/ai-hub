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
 * revisit and a defer on the way, read back from the stored rows), and a proposed intent waiting on
 * the owner's approval. High tier for the checks that read outside the answer (a quote found only in
 * the owner's own words, a path only in the project's workspace) and for one agent's session being
 * out of another agent's reach. Run with the compose stack up: see harness.ts.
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

const idIn = (pattern: RegExp, text: string): number => {
  const found = pattern.exec(text)?.[1];
  if (found === undefined) throw new Error(`no match for ${pattern} in:\n${text}`);
  return Number(found);
};

const start = async (): Promise<{
  id: number;
  answer: (key: string, answer: object) => Promise<string>;
}> => {
  const id = idIn(/Plan session (\d+)/, await planner('plan_start', {}));
  return {
    id,
    answer: async (questionKey, answer) =>
      planner('plan_answer', { planSessionId: id, questionKey, answer }),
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
  const agent = async (name: string): Promise<number> =>
    h.newAgent(user, { name, tools: ['Read', ...PLAN_TOOLS], projectIds: [project] });
  const [plannerId, otherId] = await Promise.all([agent('Planner'), agent('Other')]);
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
  const [plannerRun, otherRun] = await Promise.all([
    run(plannerId, 'planner run'),
    run(otherId, 'other run'),
  ]);
  planner = toolsOf(plannerRun.options);
  other = toolsOf(otherRun.options);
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
