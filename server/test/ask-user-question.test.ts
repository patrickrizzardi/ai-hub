import { afterAll, beforeAll, expect, test } from 'bun:test';
import { z } from 'zod';
import type { RunOptions, startTurn } from '../modules/claude/execute';
import type { HubToolDefinition } from '../modules/claude/tools';
import type { ToolText } from '../modules/claude/tools/contract';
import { DISCUSS_META, QUESTION_META } from '../modules/claude/toolEvents';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { untilFound } from './polling';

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
  });
});

afterAll(async () => {
  for (const run of runs) run.cancel();
  await h.stop();
});

// Polls the hub's own state, never a timer standing in for it.
const until = async <T>(find: () => Promise<T | undefined>): Promise<T> =>
  untilFound(find, { unlimited: true, intervalMs: 2 });

// The run's question tool, called as its CLI would call it.
const callTool = async (
  run: Run,
  name: string,
  input: Record<string, unknown>,
  signal: AbortSignal = new AbortController().signal,
): Promise<ToolText> => {
  const tool = (run.options.hubTools?.tools ?? []).find(
    (candidate: HubToolDefinition) => candidate.name === name,
  );
  if (tool === undefined) throw new Error(`the run has no ${name}`);
  return (await tool.handler(input, { signal })) as ToolText;
};

const ask = async (
  run: Run,
  input: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<ToolText> =>
  callTool(run, 'ask_user_question', { discussFirst: null, ...input }, signal);

const textOf = (result: ToolText): string => result.content.map((part) => part.text).join('\n');

test("Medium: the owner answers over HTTP and the waiting call returns it; nobody else can, nor twice, nor after the run ends (bug: the owner's answer never reaching the waiting call (or reaching it twice), another user reading or answering the owner's question, a second answer replacing the first, or a question that stays answerable after the agent's run ended)", async () => {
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

test("High: a dispatched session is refused, and a second question is refused while one is open (bug: a session another agent dispatched reaching the owner past the agent above it, and a second question opened while one waits, which would make the owner's single answer ambiguous or leave the first call blocked (the description's refusals))", async () => {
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

const questionsOf = async (
  owner: number,
  sessionId: string,
): Promise<Array<{ id: string; state: string }>> =>
  (await h.api(owner, 'GET', `/api/v1/sessions/${sessionId}/questions`)).json.questions;

const startAsker = async (
  name: string,
): Promise<{ owner: number; sessionId: string; run: Run }> => {
  const owner = await h.newUser();
  await h.newAccount(owner);
  const project = await h.newProject(owner, name);
  const agent = await h.newAgent(owner, {
    name,
    tools: ['Read', 'mcp__hub__ask_user_question', 'mcp__hub__plan_answer'],
    projectIds: [project],
  });
  const { dispatch, hubAttachOf } = await import('../modules/sessions/dispatch');
  const sessionId = await dispatch({
    userId: owner,
    agentId: agent,
    projectId: project,
    text: 'Ask.',
    attach: hubAttachOf,
  });
  const run = await until(async () =>
    Promise.resolve(runs.find((candidate) => candidate.sessionId === sessionId)),
  );
  return { owner, sessionId, run };
};

test("Medium: a filled discussFirst asks nothing, refuses both question tools until the owner writes, then null asks again (bug: the agent's pushback before a question card (the incident of card #4371) reaching the owner as nothing, because a question call that holds words either asked anyway, asked nothing and said nothing the page could show, or left the agent free to ask again before the owner replied; and the hold outliving the owner's next message. One filled call must post the words in the result's _meta (read live and on reload as discussFirst), create no question, and refuse both tools until the owner's next chat message, after which a null call asks as before)", async () => {
  const { owner, sessionId, run } = await startAsker('Discusser');

  const posted = await ask(run, {
    kind: 'open',
    question: 'Ignored?',
    discussFirst: ' Wait: is this scoped right? ',
  });
  expect(posted.isError).toBeUndefined();
  expect(posted['_meta']).toEqual({ [DISCUSS_META]: 'Wait: is this scoped right?' });
  expect(textOf(posted)).toStartWith('Not asked:');
  expect(await questionsOf(owner, sessionId)).toEqual([]);

  const refusals = await Promise.all([
    ask(run, { kind: 'open', question: 'Now?' }),
    callTool(run, 'plan_answer', {
      discussFirst: null,
      planSessionId: 1,
      questionKey: 'B1',
      answer: {},
    }),
    callTool(run, 'plan_answer', {
      discussFirst: 'More words',
      planSessionId: 1,
      questionKey: 'B1',
      answer: {},
    }),
  ]);
  for (const refused of refusals) {
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain('you filled discussFirst earlier');
  }
  expect(await questionsOf(owner, sessionId)).toEqual([]);

  const socket = await h.connect(owner);
  await socket.opened;
  socket.send({ type: 'send', sessionId, text: 'Scope is fine, go on.' });
  await socket.next((message) => message.type === 'sent' && message.sessionId === sessionId);
  await socket.close();

  const asking = ask(run, { kind: 'open', question: 'Name?' });
  const open = await until(async () => {
    const [first] = await questionsOf(owner, sessionId);
    return first?.state === 'open' ? first : undefined;
  });
  const answered = await h.api(owner, 'POST', `/api/v1/questions/${open.id}/answer`, {
    picked: [],
    text: 'Gina',
  });
  expect(answered.status).toBe(200);
  expect(textOf(await asking)).toContain('Gina');
});

test("Medium: a plain chat message while a question is open answers it, marked as typed in chat, and reaches no turn (bug: an owner's chat message sent while a question is open being queued into the turn, where the CLI rejects the pending call ('User rejected tool use') and writes a synthetic reply, so the question ended unanswered (incident of card #4371). It must answer the question with the typed text, marked typedInChat, close it answered, and start or feed no turn)", async () => {
  const { owner, sessionId, run } = await startAsker('Chatty');
  const asking = ask(run, {
    kind: 'choice',
    question: 'Which one?',
    options: ['Red', 'Blue'],
  });
  await until(async () => {
    const [first] = await questionsOf(owner, sessionId);
    return first?.state === 'open' ? first : undefined;
  });
  const runsBefore = runs.filter((candidate) => candidate.sessionId === sessionId).length;

  const socket = await h.connect(owner);
  await socket.opened;
  socket.send({ type: 'send', sessionId, text: 'Neither: let us talk about it first.' });
  await socket.next((message) => message.type === 'sent' && message.sessionId === sessionId);
  await socket.close();

  const [question] = await questionsOf(owner, sessionId);
  expect(question).toMatchObject({
    state: 'answered',
    answer: { picked: [], text: 'Neither: let us talk about it first.', typedInChat: true },
  });
  expect(textOf(await asking)).toBe(
    'The owner did not use the question’s card and typed this in the chat instead, as their answer:\nNeither: let us talk about it first.',
  );
  expect(runs.filter((candidate) => candidate.sessionId === sessionId)).toHaveLength(runsBefore);
});

test('Medium: an empty, blank, "null" or absent discussFirst asks the question like null does, on both tools (bug: card #4803, an empty discussFirst refused by the schema, and the text "null" posted to the owner as the agent\'s reply, so a planning question could not be sent)', async () => {
  const { owner, sessionId, run } = await startAsker('NoWords');
  const noWords: Array<string | undefined> = ['', '   ', 'null', ' NULL ', undefined];
  const toolInput = (tool: string): z.ZodObject<z.ZodRawShape> => {
    const found = (run.options.hubTools?.tools ?? []).find(
      (candidate: HubToolDefinition) => candidate.name === tool,
    );
    return z.object(found?.inputSchema as z.ZodRawShape);
  };
  for (const value of noWords) {
    const discussFirst = value === undefined ? {} : { discussFirst: value };
    const askedInput = { kind: 'open', question: 'Name?', ...discussFirst };
    const planInput = { planSessionId: 1, questionKey: 'B1', answer: {}, ...discussFirst };
    expect(toolInput('ask_user_question').safeParse(askedInput).success).toBe(true);
    expect(toolInput('plan_answer').safeParse(planInput).success).toBe(true);

    const planned = await callTool(run, 'plan_answer', planInput);
    expect(planned['_meta']).toBeUndefined();
    expect(textOf(planned)).not.toStartWith('Not asked:');

    const before = (await questionsOf(owner, sessionId)).length;
    const asking = callTool(run, 'ask_user_question', askedInput);
    const open = await until(async () => {
      const questions = await questionsOf(owner, sessionId);
      return questions.length > before && questions[before]?.state === 'open'
        ? questions[before]
        : undefined;
    });
    const answered = await h.api(owner, 'POST', `/api/v1/questions/${open.id}/answer`, {
      picked: [],
      text: 'Gina',
    });
    expect(answered.status).toBe(200);
    const result = await asking;
    expect(result['_meta']).toEqual({ [QUESTION_META]: open.id });
    expect(textOf(result)).toContain('Gina');
  }
});
