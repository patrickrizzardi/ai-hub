import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { RunOptions, startTurn } from '../modules/claude/execute';
import type { HubToolDefinition } from '../modules/claude/tools';
import type { ToolText } from '../modules/claude/tools/contract';
import { startHarness } from './harness';
import type { Harness } from './harness';
import Session from '../database/models/Session';
import SessionMessage from '../database/models/SessionMessage';
import Task from '../database/models/Task';
import type { OwnerAskModel } from '../modules/sessions/ownerAskModel';
import { textOf as messageText } from '../modules/claude/turnInput';

const runs: Array<{ sessionId: string; prompt: string; options: RunOptions }> = [];

const stubRunner: typeof startTurn = (prompt, session, options, { emit }) => {
  runs.push({
    sessionId: session.id,
    prompt: typeof prompt === 'string' ? prompt : messageText(prompt.at(-1) ?? ''),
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

type Call = (tool: string, input: Record<string, unknown>) => Promise<ToolText>;

const textOf = (result: ToolText): string => result.content.map((part) => part.text).join('\n');

const ORDER = 'Add the onboarding page to the admin app, I want it this week';
const ORDER_TO_DISPATCHER = 'Ship the billing export before Friday';
const ORDER_TO_UNRELATED_SESSION = 'Rename the staging database';
const CHIEF_SECRET = 'sk-live-owner-ask-0123456789';
const ORDER_WITH_SECRET = `Use the key ${CHIEF_SECRET} for the billing export`;
const TOOL_RESULTS_AFTER_ORDER = 70;

let askModel: OwnerAskModel['classify'] = async () => Promise.reject(new Error('no model set'));
const asked: Array<{ title: string; messages: ReadonlyArray<string> }> = [];

interface World {
  worker: Call;
  taskId: () => Promise<number>;
  ledCardId: () => Promise<number>;
}

let w: World;

beforeAll(async () => {
  h = await startHarness({
    runner: stubRunner,
    measureTokens: async (texts) => Promise.resolve(texts.map((text) => text.length)),
    measureToolTokens: async (tools) => Promise.resolve(tools.length),
    measureHubToolTokens: async () => Promise.resolve(1),
    ownerAskModel: {
      timeoutMs: 1000,
      classify: async (card, messages, signal, token) => {
        asked.push({ title: card.title, messages });
        return askModel(card, messages, signal, token);
      },
    },
  });
  const user = await h.newUser();
  await h.newAccount(user);
  const project = await h.newProject(user, 'alpha');
  const agentId = await h.newAgent(user, {
    name: 'Worker',
    tools: ['Read', 'mcp__hub__accept_task', 'mcp__hub__move_task'],
    projectIds: [project],
  });
  const ledAgentId = await h.newAgent(user, {
    name: 'Led',
    tools: ['Read'],
    projectIds: [project],
  });
  await h.newLine(user, await h.newSeat(user, agentId), await h.newSeat(user, ledAgentId));
  const socket = h.connect(user);
  await socket.opened;
  socket.send({ type: 'send', agentId, projectId: project, text: 'worker run' });
  let call: Call | undefined;
  for (let waited = 0; waited < 5000 && call === undefined; waited += 5) {
    const run = runs.find((candidate) => candidate.prompt === 'worker run');
    if (run !== undefined) {
      call = async (tool, input) => {
        const definition = (run.options.hubTools?.tools ?? []).find(
          (candidate: HubToolDefinition) => candidate.name === tool,
        );
        if (definition === undefined) throw new Error(`the run has no ${tool}`);
        return (await definition.handler(input, {
          signal: new AbortController().signal,
        })) as ToolText;
      };
    } else await Bun.sleep(5);
  }
  await socket.close();
  if (call === undefined) throw new Error('the run did not start');
  const session = await Session.findOne({ where: { agentId } });
  if (session === null) throw new Error('no session');
  await SessionMessage.create({
    sessionId: session.id,
    subpath: '',
    uuid: crypto.randomUUID(),
    type: 'user',
    payload: { type: 'user', message: { role: 'user', content: ORDER } },
    fromSessionId: null,
  });
  for (let i = 0; i < TOOL_RESULTS_AFTER_ORDER; i += 1) {
    await SessionMessage.create({
      sessionId: session.id,
      subpath: '',
      uuid: crypto.randomUUID(),
      type: 'user',
      payload: {
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: `tool-${i}`, content: 'done' }],
        },
      },
      fromSessionId: null,
    });
  }
  const { createSecret } = await import('../modules/secrets/store');
  await createSecret(user, {
    kind: 'project',
    projectId: project,
    envName: 'BILLING_KEY',
    name: 'BILLING_KEY',
    value: CHIEF_SECRET,
  });
  const dispatcher = await Session.create({
    id: crypto.randomUUID(),
    accountId: session.accountId,
    userId: user,
    agentId,
    projectId: project,
  });
  const unrelated = await Session.create({
    id: crypto.randomUUID(),
    accountId: session.accountId,
    userId: user,
    agentId,
    projectId: project,
  });
  await session.update({ parentSessionId: dispatcher.id });
  for (const [target, text] of [
    [dispatcher.id, ORDER_TO_DISPATCHER],
    [dispatcher.id, ORDER_WITH_SECRET],
    [unrelated.id, ORDER_TO_UNRELATED_SESSION],
  ] as const) {
    await SessionMessage.create({
      sessionId: target,
      subpath: '',
      uuid: crypto.randomUUID(),
      type: 'user',
      payload: { type: 'user', message: { role: 'user', content: text } },
      fromSessionId: null,
    });
  }
  const taskId = async (): Promise<number> => {
    const card = await Task.create({
      userId: user,
      title: 'Approve the onboarding page you asked for',
      notes: 'FYI, built as ordered.',
      status: 'inProgress',
      assignedAgentId: agentId,
      acceptedSessionId: session.id,
    });
    return card.id;
  };
  const ledCardId = async (): Promise<number> => {
    const card = await Task.create({
      userId: user,
      title: 'Approve the onboarding page you asked for',
      notes: 'FYI, built as ordered.',
      status: 'blocked',
      blockedBy: 'lead',
      blockedReason: 'Stuck',
      assignedAgentId: ledAgentId,
    });
    return card.id;
  };
  w = { worker: call, taskId, ledCardId };
});

afterAll(async () => {
  await h.stop();
});

const block = async (id: number): Promise<ToolText> =>
  w.worker('move_task', { id, to: 'blocked', blockedBy: 'owner', reason: 'Please approve' });

describe('a card blocked on the owner', () => {
  test('Medium: a card asking approval of ordered work is blocked on Chief instead of refused, and the refused card is left as it was', async () => {
    const id = await w.taskId();
    const before = (await Task.findByPk(id))?.toJSON();
    askModel = async () => Promise.resolve({ verdict: 'ordered', words: 'i want it this week' });
    const refused = await block(id);
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain('his words: "i want it this week"');
    expect(textOf(refused)).toContain('Do the work');
    expect((await Task.findByPk(id))?.toJSON()).toEqual(before);
    expect(asked.at(-1)?.title).toBe('Approve the onboarding page you asked for');
  });

  test('Medium: a real decision is refused as if ordered, instead of passing to Chief', async () => {
    const id = await w.taskId();
    askModel = async () => Promise.resolve({ verdict: 'pass', words: null });
    expect(textOf(await block(id))).toContain('now blocked');
    expect((await Task.findByPk(id))?.status).toBe('blocked');
  });

  test('Medium: a model error refuses the move instead of failing open', async () => {
    const id = await w.taskId();
    askModel = async () => Promise.reject(new Error('Haiku is down'));
    expect(textOf(await block(id))).toContain('now blocked');
    expect((await Task.findByPk(id))?.status).toBe('blocked');
  });

  test('Medium: an ordered refusal whose quote is not in his messages hides a real decision from Chief instead of passing', async () => {
    const id = await w.taskId();
    askModel = async () => Promise.resolve({ verdict: 'ordered', words: 'a made-up quote' });
    expect(textOf(await block(id))).toContain('now blocked');
    expect((await Task.findByPk(id))?.status).toBe('blocked');
  });

  test('Medium: an FYI card is blocked on Chief because it has no quote of his, instead of refused', async () => {
    const id = await w.taskId();
    askModel = async () => Promise.resolve({ verdict: 'inform', words: null });
    const refused = await block(id);
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain('Do the work');
    expect(textOf(refused)).not.toContain('his words');
    expect((await Task.findByPk(id))?.status).toBe('inProgress');
  });

  test("Medium: Chief's words are read from the moving session only, so an order sent to its dispatcher is missed, an order behind many tool results is missed, and his secret values reach the check and the refusal", async () => {
    const id = await w.taskId();
    askModel = async () => Promise.resolve({ verdict: 'pass', words: null });
    await block(id);
    const messages = asked.at(-1)?.messages ?? [];
    expect(messages).toContain(ORDER);
    expect(messages).toContain(ORDER_TO_DISPATCHER);
    expect(messages).not.toContain(ORDER_TO_UNRELATED_SESSION);
    expect(messages.join('\n')).not.toContain(CHIEF_SECRET);
    expect(messages.join('\n')).toContain('for the billing export');
    askModel = async () =>
      Promise.resolve({ verdict: 'ordered', words: 'billing export before friday' });
    const refused = await block(await w.taskId());
    expect(textOf(refused)).toContain('his words: "billing export before friday"');
    askModel = async () => Promise.resolve({ verdict: 'ordered', words: ORDER_WITH_SECRET });
    expect(textOf(await block(await w.taskId()))).not.toContain(CHIEF_SECRET);
  });

  test('Medium: a check that never answers holds the move past its timeout instead of letting it through', async () => {
    const id = await w.taskId();
    askModel = async () => new Promise(() => undefined);
    const started = performance.now();
    expect(textOf(await block(id))).toContain('now blocked');
    expect(performance.now() - started).toBeLessThan(5000);
  });

  test('Medium: an escalation landing a card on the owner lets an ordered ask through unchecked', async () => {
    askModel = async () => Promise.resolve({ verdict: 'ordered', words: 'i want it this week' });
    const id = await w.ledCardId();
    const refused = await w.worker('move_task', {
      id,
      to: 'blocked',
      escalate: true,
      reason: 'Please approve',
    });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain('Do the work');
    expect((await Task.findByPk(id))?.blockedBy).toBe('lead');
    askModel = async () => Promise.resolve({ verdict: 'pass', words: null });
    const passed = await w.worker('move_task', {
      id,
      to: 'blocked',
      escalate: true,
      reason: 'A real decision',
    });
    expect(textOf(passed)).toContain('waits on the owner');
    expect((await Task.findByPk(id))?.blockedBy).toBe('patrick');
  });
});
