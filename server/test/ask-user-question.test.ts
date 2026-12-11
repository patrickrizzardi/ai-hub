import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { RunOptions, startTurn } from '../modules/claude/execute';
import type { HubToolDefinition } from '../modules/claude/tools';
import type { ToolText } from '../modules/claude/tools/contract';
import { QUESTION_META } from '../modules/claude/toolEvents';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * ask_user_question (claude/tools/askUserQuestion.ts, sessions/ownerQuestions.ts) as an agent and
 * its owner use it: the real app, database and hub tools, with the agent runner replaced by a stub
 * whose turn stays open until it is stopped, so the tool is called the way the CLI calls it, through
 * the handler the run was given, while the owner answers over HTTP. One Medium-tier endpoint flow:
 * the answer reaching the waiting call, with the refusals a caller handles differently (another
 * user's 404, a second answer's 409, an answer after the run ended). The rules of a question and an
 * answer are their own High-tier tables (sessions/ownerQuestionRules.test.ts).
 */

interface Run {
  sessionId: string;
  options: RunOptions;
  cancel: () => void;
}

const runs: Array<Run> = [];

const stubRunner: typeof startTurn = (_prompt, session, options, { emit, openingId }) => {
  if (openingId !== undefined)
    emit({ type: 'messageDelivered', id: openingId, sessionId: session.id });
  const ended = Promise.withResolvers<boolean>();
  runs.push({ sessionId: session.id, options, cancel: () => ended.resolve(true) });
  const done = (async () => {
    const cancelled = await ended.promise;
    emit({
      type: 'turnEnd',
      resultUuid: crypto.randomUUID(),
      isError: false,
      cancelled,
      terminalReason: cancelled ? 'aborted_tools' : null,
      undelivered: [],
      durationMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      sessionId: session.id,
    });
    return {
      blocks: [],
      resultUuid: crypto.randomUUID(),
      isError: false,
      failure: null,
      cancelled,
      terminalReason: cancelled ? 'aborted_tools' : null,
      turnUsd: 0,
      totalUsd: 0,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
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
  return { send: () => null, cancel: () => ended.resolve(true), done };
};

let h: Harness;

beforeAll(async () => {
  h = await startHarness({
    runner: stubRunner,
    measureTokens: async (texts) => Promise.resolve(texts.map((text) => text.length)),
    measureToolTokens: async (tools) => Promise.resolve(tools.length),
    measureHubToolTokens: async () => Promise.resolve(1),
  });
});

afterAll(async () => {
  for (const run of runs) run.cancel();
  await h.stop();
});

// Polls the hub's own state, never a timer standing in for it.
const until = async <T>(find: () => Promise<T | undefined>): Promise<T> => {
  for (;;) {
    const found = await find();
    if (found !== undefined) return found;
    await Bun.sleep(2);
  }
};

// The run's question tool, called as its CLI would call it.
const ask = async (
  run: Run,
  input: Record<string, unknown>,
  signal: AbortSignal = new AbortController().signal,
): Promise<ToolText> => {
  const tool = (run.options.hubTools?.tools ?? []).find(
    (candidate: HubToolDefinition) => candidate.name === 'ask_user_question',
  );
  if (tool === undefined) throw new Error('the run has no ask_user_question');
  return (await tool.handler(input, { signal })) as ToolText;
};

const textOf = (result: ToolText): string => result.content.map((part) => part.text).join('\n');

// Bug caught: the owner's answer never reaching the waiting call (or reaching it twice), another
// user reading or answering the owner's question, a second answer replacing the first, or a
// question that stays answerable after the agent's run ended. Tier: Medium (the endpoint's flow;
// its 404 is the one cross-user negative for the question resource).
test('the owner answers over HTTP and the waiting call returns it; nobody else can, nor twice, nor after the run ends', async () => {
  const owner = await h.newUser();
  const stranger = await h.newUser();
  await h.newAccount(owner);
  const project = await h.newProject(owner, 'alpha');
  const agent = await h.newAgent(owner, {
    name: 'Planner',
    tools: ['Read', 'mcp__hub__ask_user_question'],
    projectIds: [project],
  });
  const { dispatch, hubAttachOf } = await import('../modules/sessions/dispatch');
  const sessionId = await dispatch({
    userId: owner,
    agentId: agent,
    projectId: project,
    text: 'Plan the queue.',
    attach: hubAttachOf,
  });
  const run = await until(async () =>
    Promise.resolve(runs.find((candidate) => candidate.sessionId === sessionId)),
  );

  const asking = ask(run, {
    kind: 'multi',
    question: 'Which places show that an agent waits on you?',
    options: ['Sessions list', 'Activity bar'],
  });
  const listed = await until(async () => {
    const answer = await h.api(owner, 'GET', `/api/v1/sessions/${sessionId}/questions`);
    return answer.json.questions?.[0]?.state === 'open' ? answer.json.questions[0] : undefined;
  });
  expect(listed).toMatchObject({ agentName: 'Planner', kind: 'multi', closedAt: null });
  const session = await h.api(owner, 'GET', `/api/v1/sessions/${sessionId}`);
  expect([session.json.state, session.json.askingOwner]).toEqual(['waiting', true]);

  const path = `/api/v1/questions/${listed.id}/answer`;
  const body = { picked: [1, 0], text: 'The tab title' };
  expect((await h.api(stranger, 'GET', `/api/v1/sessions/${sessionId}/questions`)).status).toBe(
    404,
  );
  expect((await h.api(stranger, 'POST', path, body)).status).toBe(404);

  const answered = await h.api(owner, 'POST', path, body);
  expect(answered.status).toBe(200);
  expect(answered.json).toMatchObject({
    id: listed.id,
    state: 'answered',
    answer: { picked: [0, 1], text: 'The tab title' },
  });
  const result = await asking;
  expect(result.isError).toBeUndefined();
  expect(result['_meta']).toEqual({ [QUESTION_META]: listed.id });
  expect(textOf(result)).toBe(
    'The owner picked 3 answers:\n- option 1 of 2: Sessions list\n- option 2 of 2: Activity bar\n- Other: the owner wrote their own answer, below\nThe owner’s words for Other:\nThe tab title',
  );

  const again = await h.api(owner, 'POST', path, { picked: [0], text: null });
  expect([again.status, again.json.error, again.json.current?.answer]).toEqual([
    409,
    'This question was already answered.',
    { picked: [0, 1], text: 'The tab title' },
  ]);

  // the run ends while a second question waits: the question closes and takes no answer
  const stop = new AbortController();
  const second = ask(run, { kind: 'open', question: 'What is it called?' }, stop.signal);
  const open = await until(async () => {
    const answer = await h.api(owner, 'GET', `/api/v1/sessions/${sessionId}/questions`);
    return answer.json.questions?.[1]?.state === 'open' ? answer.json.questions[1] : undefined;
  });
  stop.abort();
  expect(textOf(await second)).toStartWith('No answer: your run ended');
  const late = await h.api(owner, 'POST', `/api/v1/questions/${open.id}/answer`, {
    picked: [],
    text: 'Ask me',
  });
  expect([late.status, late.json.current?.state]).toEqual([409, 'ended']);
  expect((await h.api(owner, 'GET', '/api/v1/board/waiting')).json).toEqual([]);
});

// Bug caught (the description's refusals): a session another agent dispatched reaching the owner
// past the agent above it, and a second question opened while one waits, which would make the
// owner's single answer ambiguous or leave the first call blocked. Tier: High (authorization).
test('a dispatched session is refused, and a second question is refused while one is open', async () => {
  const owner = await h.newUser();
  await h.newAccount(owner);
  const project = await h.newProject(owner, 'beta');
  const agent = await h.newAgent(owner, {
    name: 'Asker',
    tools: ['Read', 'mcp__hub__ask_user_question'],
    projectIds: [project],
  });
  const { dispatch, hubAttachOf } = await import('../modules/sessions/dispatch');
  const start = async (parentSessionId?: string): Promise<Run> => {
    const sessionId = await dispatch({
      userId: owner,
      agentId: agent,
      projectId: project,
      text: 'Ask.',
      attach: hubAttachOf,
      ...(parentSessionId === undefined ? {} : { parentSessionId }),
    });
    return until(async () =>
      Promise.resolve(runs.find((candidate) => candidate.sessionId === sessionId)),
    );
  };
  const parent = await start();
  const child = await start(parent.sessionId);

  const refused = await ask(child, { kind: 'open', question: 'Can I decide this?' });
  expect(refused.isError).toBe(true);
  expect(textOf(refused)).toContain('only an agent the owner talks to directly can ask the owner');

  const waiting = ask(parent, { kind: 'open', question: 'First?' });
  const first = await until(async () => {
    const answer = await h.api(owner, 'GET', `/api/v1/sessions/${parent.sessionId}/questions`);
    return answer.json.questions?.[0]?.state === 'open' ? answer.json.questions[0] : undefined;
  });
  const second = await ask(parent, { kind: 'open', question: 'Second?' });
  expect(second.isError).toBe(true);
  expect(textOf(second)).toContain('you already have a question open');

  const answered = await h.api(owner, 'POST', `/api/v1/questions/${first.id}/answer`, {
    picked: [],
    text: 'Yes',
  });
  expect(answered.status).toBe(200);
  expect(textOf(await waiting)).toContain('Yes');
});
