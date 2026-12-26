import { withDispatchCard } from './dispatchCard';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { RunOptions, startTurn } from '../modules/claude/execute';
import type { HubToolDefinition } from '../modules/claude/tools';
import type { ToolText } from '../modules/claude/tools/contract';
import { startHarness } from './harness';
import type { Harness } from './harness';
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

const BOARD_TOOLS = ['mcp__hub__dispatch_agent', 'mcp__hub__read_task', 'mcp__hub__create_task'];

type Call = (tool: string, input: Record<string, unknown>) => Promise<ToolText>;

const textOf = (result: ToolText): string => result.content.map((part) => part.text).join('\n');

const toolsOf =
  (options: RunOptions): Call =>
  async (tool, input) => {
    const definition = (options.hubTools?.tools ?? []).find(
      (candidate: HubToolDefinition) => candidate.name === tool,
    );
    if (definition === undefined) throw new Error(`the run has no ${tool}`);
    return (await definition.handler(await withDispatchCard(tool, input), {
      signal: new AbortController().signal,
    })) as ToolText;
  };

const untilRun = async (
  find: (run: (typeof runs)[number]) => boolean,
): Promise<(typeof runs)[number]> => {
  for (let waited = 0; waited < 5000; waited += 5) {
    const found = runs.find(find);
    if (found !== undefined) return found;
    await Bun.sleep(5);
  }
  throw new Error('the run did not start');
};

interface World {
  user: number;
  workerId: number;
  leadId: number;
  project: number;
  lead: Call;
  worker: Call;
}

let w: World;

let briefedWorkerId = 0;

beforeAll(async () => {
  h = await startHarness({ runner: stubRunner });
  const user = await h.newUser();
  await h.newAccount(user);
  const project = await h.newProject(user, 'alpha');
  const agent = async (name: string): Promise<number> =>
    h.newAgent(user, { name, tools: ['Read', ...BOARD_TOOLS], projectIds: [project] });
  const [leadId, workerId, briefedId] = await Promise.all([
    agent('Lead'),
    agent('Worker'),
    agent('Briefed'),
  ]);
  const leadSeat = await h.newSeat(user, leadId);
  await h.newLine(user, leadSeat, await h.newSeat(user, workerId));
  const { default: OrgLine } = await import('../database/models/OrgLine');
  const briefedLine = await h.newLine(user, leadSeat, await h.newSeat(user, briefedId));
  await OrgLine.update({ backBrief: true }, { where: { id: briefedLine } });
  briefedWorkerId = briefedId;
  const socket = h.connect(user);
  await socket.opened;
  socket.send({ type: 'send', agentId: leadId, projectId: project, text: 'lead run' });
  const run = await untilRun((candidate) => candidate.prompt === 'lead run');
  await socket.close();
  w = { user, workerId, leadId, project, lead: toolsOf(run.options), worker: toolsOf(run.options) };
});

afterAll(async () => {
  await h.stop();
});

const INTENT = { quote: 'make the brief mechanical', source: 'the owner, 2026-12-26' };
const FACTS = [
  {
    claim: 'the schema is in dispatchAgent.ts',
    source: 'server/modules/claude/tools/dispatchAgent.ts:51',
  },
  { claim: 'a page exists for it', source: 'unverified' },
];

const sessionCount = async (): Promise<number> => {
  const { default: Session } = await import('../database/models/Session');
  return Session.count({ where: { userId: w.user } });
};

const newCard = async (title: string): Promise<number> =>
  Number(
    /#(\d+)/.exec(
      textOf(
        await w.lead('create_task', {
          title,
          projectId: w.project,
          verifyLenses: ['none'],
          verifyNoneReason: 'a fixture card',
        }),
      ),
    )?.[1],
  );

describe('dispatch_agent brief fields', () => {
  const dispatchNew = async (
    extra: Record<string, unknown>,
    agentId = w.workerId,
  ): Promise<ToolText> =>
    w.lead('dispatch_agent', {
      agentId,
      projectId: w.project,
      text: 'Do the work.',
      noBrief: true,
      ...extra,
    });

  const refusals: Array<[string, Record<string, unknown>, string]> = [
    ['no intent', { facts: FACTS }, 'intent: Required'],
    ['no facts', { intent: INTENT }, 'facts: Required'],
    ['empty facts', { intent: INTENT, facts: [] }, 'at least one fact'],
    [
      'a fact source that is prose',
      { intent: INTENT, facts: [{ claim: 'x', source: 'I remember it' }] },
      'must be "card #123"',
    ],
    ['an intent with no source', { intent: { quote: 'x' }, facts: FACTS }, 'intent.source'],
  ];

  test.each(refusals)(
    'High: untrusted brief input, %s, is refused with an example and no agent starts',
    async (_name, extra, message) => {
      const before = await sessionCount();
      const refused = await dispatchNew(extra);
      expect(refused.isError).toBe(true);
      expect(textOf(refused)).toStartWith('Dispatch refused:');
      expect(textOf(refused)).toContain(message);
      expect(textOf(refused)).toContain('State the real intent and the real sources');
      expect(await sessionCount()).toBe(before);
    },
  );

  test('High: intent and facts with a continued session or a replacement are refused, not ignored', async () => {
    const continued = await dispatchNew({
      sessionId: 'any',
      agentId: undefined,
      projectId: undefined,
      intent: INTENT,
    });
    expect(textOf(continued)).toContain('only for new work');
    const replaced = await dispatchNew({
      replacesSessionId: 'any',
      handoff: { state: 'a', remaining: 'b', traps: 'c' },
      intent: INTENT,
      facts: FACTS,
    });
    expect(textOf(replaced)).toContain('only for new work');
  });

  test('Medium: the stated intent and facts reach the new agent in its first message after the task', async () => {
    const sent = await dispatchNew({
      intent: INTENT,
      facts: FACTS,
      taskId: await newCard('Sent for'),
    });
    const sessionId = /^sessionId: (\S+)$/m.exec(textOf(sent))?.[1] ?? '';
    const run = await untilRun((candidate) => candidate.sessionId === sessionId);
    expect(run.prompt).toStartWith('Do the work.\n\n');
    expect(run.prompt).toContain('Intent (the owner, 2026-12-26):\nmake the brief mechanical');
    expect(run.prompt).toContain(
      '- the schema is in dispatchAgent.ts (source: server/modules/claude/tools/dispatchAgent.ts:51)',
    );
    expect(run.prompt).toContain('- a page exists for it (source: unverified)');
  });

  test('High: on a back-brief line a text that asks for a back brief is refused naming the hub request, and the stated fields follow the hub block and the task', async () => {
    const before = await sessionCount();
    const refused = await dispatchNew(
      { intent: INTENT, facts: FACTS, text: 'Send me a back-brief with 6 design questions.' },
      briefedWorkerId,
    );
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain("hub's own request already asks the agent for its plan");
    expect(textOf(refused)).toContain('Design questions from you belong to the specialist');
    expect(await sessionCount()).toBe(before);

    const sent = await dispatchNew(
      { intent: INTENT, facts: FACTS, taskId: await newCard('Briefed') },
      briefedWorkerId,
    );
    const sessionId = /^sessionId: (\S+)$/m.exec(textOf(sent))?.[1] ?? '';
    const run = await untilRun((candidate) => candidate.sessionId === sessionId);
    const { prompt } = run;
    expect(prompt).toStartWith('<hub-message>\nThis is a back brief.');
    expect(prompt.indexOf('Do the work.')).toBeGreaterThan(prompt.indexOf('Do NOT start the work'));
    expect(prompt.indexOf('Intent (')).toBeGreaterThan(prompt.indexOf('Do the work.'));
  });
});

describe('create_task brief fields', () => {
  const create = async (extra: Record<string, unknown>): Promise<ToolText> =>
    w.lead('create_task', {
      title: 'A card',
      verifyLenses: ['none'],
      verifyNoneReason: 'a fixture card',
      noBrief: true,
      ...extra,
    });

  test.each([
    ['no kind', { intent: INTENT, facts: FACTS }, 'kind: Required'],
    ['no intent', { kind: 'fix', facts: FACTS }, 'intent: Required'],
    ['no facts', { kind: 'fix', intent: INTENT }, 'facts: Required'],
    [
      'a feature with no alreadyExists',
      { kind: 'feature', intent: INTENT, facts: FACTS },
      'alreadyExists: Required for kind "feature"',
    ],
    [
      'a feature with an empty reason',
      { kind: 'feature', intent: INTENT, facts: FACTS, alreadyExists: { noneReason: '' } },
      'alreadyExists',
    ],
    [
      'alreadyExists on a fix',
      { kind: 'fix', intent: INTENT, facts: FACTS, alreadyExists: { noneReason: 'x' } },
      'only for a card with kind "feature"',
    ],
  ])(
    'High: untrusted brief input, %s, is refused and no card is made',
    async (_name, extra, message) => {
      const { default: Task } = await import('../database/models/Task');
      const before = await Task.count({ where: { userId: w.user } });
      const refused = await create(extra);
      expect(refused.isError).toBe(true);
      expect(textOf(refused)).toStartWith('Create refused:');
      expect(textOf(refused)).toContain(message);
      expect(await Task.count({ where: { userId: w.user } })).toBe(before);
    },
  );

  test('High: a feature card citing a Scout card that does not exist is refused', async () => {
    const refused = await create({
      kind: 'feature',
      intent: INTENT,
      facts: FACTS,
      alreadyExists: { scoutCardId: 999_999_999 },
    });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain('Card not found');
  });

  test('Medium: a feature card with a Scout card or a reason is made, and its notes carry the intent, facts and answer', async () => {
    const scout = await newCard('Scout map');
    const made = await create({
      title: 'Feature',
      notes: 'My own notes.',
      kind: 'feature',
      intent: INTENT,
      facts: FACTS,
      alreadyExists: { scoutCardId: scout },
    });
    expect(textOf(made)).toContain('Card created.');
    const id = Number(/#(\d+)/.exec(textOf(made))?.[1]);
    const read = textOf(await w.lead('read_task', { id }));
    expect(read).toContain('My own notes.');
    expect(read).toContain('**Intent** (the owner, 2026-12-26): make the brief mechanical');
    expect(read).toContain('(source: unverified)');
    expect(read).toContain(`**Already exists?** see card #${scout}`);
    const reasoned = await create({
      kind: 'feature',
      intent: INTENT,
      facts: FACTS,
      alreadyExists: { noneReason: 'new endpoint, grep found nothing' },
    });
    expect(textOf(reasoned)).toContain('Card created.');
  });
});
