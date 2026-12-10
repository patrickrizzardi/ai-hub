import { afterAll, beforeAll, expect, test } from 'bun:test';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../database/models';
import Session from '../database/models/Session';
import type { RunOptions, startTurn } from '../modules/claude/execute';
import type { HubToolDefinition } from '../modules/claude/tools';
import type { ToolText } from '../modules/claude/tools/contract';
import { fileForOwner, moveTask } from '../modules/board/moves';
import { insertTask } from '../modules/board/tasks';
import { inBoardTransaction } from '../modules/board/write';
import { endOpenQuestions } from '../modules/sessions/ownerQuestions';
import { readOwnerReply } from '../modules/sessions/ownerReply';
import type { OwnerReplyAnswer, OwnerReplyModel } from '../modules/sessions/ownerReplyModel';
import type { ClosedRun } from '../modules/sessions/runLog';
import { updateHubSettings } from '../modules/settings/hubSettings';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The two guards that keep a decision an agent needs from the owner from getting lost (card #2054):
 * a question the owner leaves unanswered becomes a card blocked on the owner
 * (sessions/ownerQuestions.ts, ownerCards.ts), and a decision buried in a reply becomes one after
 * the wait unless the owner answers in the chat (sessions/ownerDecisions.ts). The real app and
 * database, the agent runner and the reply-check model replaced by stubs; the owner's Inbox is
 * GET /board/waiting. Medium tier: the filing flows and the negatives a caller handles differently.
 * What the model counts as a decision is its prompt's judgment (ownerReplyModel.ts) and is not
 * tested here; these tests give the model's answer and hold the hub to it.
 */

interface Run {
  sessionId: string;
  options: RunOptions;
  cancel: () => void;
}

const runs: Array<Run> = [];
const prompts: Array<{ sessionId: string; text: string }> = [];

const stubRunner: typeof startTurn = (prompt, session, options, { emit, openingId }) => {
  if (openingId !== undefined)
    emit({ type: 'messageDelivered', id: openingId, sessionId: session.id });
  prompts.push({ sessionId: session.id, text: JSON.stringify(prompt) });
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

let decisionOf = (_reply: string): string | null => null;

const replyModel: OwnerReplyModel = {
  model: 'fake-ownerReplyModel',
  timeoutMs: 1000,
  classify: async (reply): Promise<OwnerReplyAnswer> => {
    const decision = decisionOf(reply);
    return Promise.resolve({
      verdict: decision === null ? 'done' : 'waiting',
      decision,
      model: 'fake-ownerReplyModel',
      usage: null,
    });
  },
};

let h: Harness;

beforeAll(async () => {
  h = await startHarness({
    runner: stubRunner,
    ownerReplyModel: replyModel,
    measureTokens: async (texts) => Promise.resolve(texts.map((text) => text.length)),
    measureToolTokens: async (tools) => Promise.resolve(tools.length),
    measureHubToolTokens: async () => Promise.resolve(1),
  });
  // the hub's tool wait is 2 s (the setting's floor of 5 s less the 3 s margin), which is also how
  // long a buried decision waits before it is filed
  await updateHubSettings({ waitTimeoutSeconds: 5 });
});

afterAll(async () => {
  for (const run of runs) run.cancel();
  await updateHubSettings({ waitTimeoutSeconds: null });
  await h.stop();
});

const until = async <T>(find: () => Promise<T | undefined>): Promise<T> => {
  for (;;) {
    const found = await find();
    if (found !== undefined) return found;
    await Bun.sleep(5);
  }
};

interface Waiting {
  id: number;
  title: string;
  notes: string;
}

const waitingOf = async (user: number): Promise<Array<Waiting>> =>
  (await h.api(user, 'GET', '/api/v1/board/waiting')).json as Array<Waiting>;

const textOf = (result: ToolText): string => result.content.map((part) => part.text).join('\n');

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

// Bug caught: a question the owner never answered in the chat dying with its wait (or the run's
// end), so the decision the agent needed is lost; the owner's answer on the card not reaching the
// agent; a second card for one question. Tier: Medium.
test('an unanswered question waits in the Inbox as a card, and the answer on it wakes the agent', async () => {
  const owner = await h.newUser();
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
    text: 'Plan the rollout.',
    attach: hubAttachOf,
  });
  const run = await until(async () =>
    Promise.resolve(runs.find((candidate) => candidate.sessionId === sessionId)),
  );

  const unanswered = await ask(run, {
    kind: 'choice',
    question: 'Which rollout do you want?\n\nThe old path stays for a week.',
    options: ['Now', 'Next week'],
  });
  const [card] = await waitingOf(owner);
  expect(card).toMatchObject({ title: 'Question from Planner: Which rollout do you want?' });
  expect(card?.notes).toContain('1. Now');
  expect(card?.notes).toContain('2. Next week');
  expect(textOf(unanswered)).toContain(`The hub filed it as card #${card?.id}`);
  expect(await waitingOf(owner)).toHaveLength(1);

  run.cancel();
  await until(async () => {
    const session = await h.api(owner, 'GET', `/api/v1/sessions/${sessionId}`);
    return session.json.state === 'waiting' || session.json.state === 'idle' ? true : undefined;
  });
  const before = prompts.length;
  await moveTask(owner, { kind: 'owner' }, card?.id ?? 0, {
    to: 'inProgress',
    decision: 'rejected',
    reason: 'Next week, after the freeze',
  });
  const woken = await until(async () =>
    Promise.resolve(
      prompts
        .slice(before)
        .find((sent) => sent.sessionId === sessionId && sent.text.includes('freeze')),
    ),
  );
  expect(woken.text).toContain(`#${card?.id}`);
  expect(await waitingOf(owner)).toHaveLength(0);

  // the run ending during a second question files its card too
  const second = runs.findLast((candidate) => candidate.sessionId === sessionId) ?? run;
  const stop = new AbortController();
  const ended = ask(second, { kind: 'open', question: 'What is it called?' }, stop.signal);
  await until(async () => {
    const questions = await h.api(owner, 'GET', `/api/v1/sessions/${sessionId}/questions`);
    return questions.json.questions?.[1]?.state === 'open' ? true : undefined;
  });
  stop.abort();
  expect(textOf(await ended)).toStartWith('No answer: your run ended');
  const [again] = await waitingOf(owner);
  expect(again?.title).toBe('Question from Planner: What is it called?');
});

interface Owner {
  user: number;
  accountId: number;
  agentId: number;
}

const makeSession = async (owner: Owner, parent: string | null = null): Promise<string> => {
  const id = crypto.randomUUID();
  await Session.create({
    id,
    userId: owner.user,
    accountId: owner.accountId,
    agentId: owner.agentId,
    title: 'work',
    parentSessionId: parent,
    projectId: null,
    noProject: true,
    originalBrief: parent === null ? null : 'brief',
  });
  return id;
};

const closedRunOf = (owner: Owner, sessionId: string, lastReply: string): ClosedRun => ({
  runId: crypto.randomUUID(),
  sessionId,
  userId: owner.user,
  startedAt: new Date(),
  outcome: 'finished',
  lastReply,
});

// Bug caught: a decision buried in a reply never reaching the Inbox, or reaching it twice (two
// replies, or beside a card the agent filed itself), or filed though the owner answered in the chat,
// the reply asked for no decision, or no one the owner talks to directly asked it. Tier: Medium.
test('a buried decision becomes exactly one card after the wait; no decision, a chat answer, an open card or a dispatched session files none', async () => {
  const owner: Owner = {
    user: await h.newUser(),
    accountId: 0,
    agentId: 0,
  };
  owner.accountId = await h.newAccount(owner.user);
  owner.agentId = await h.newAgent(owner.user, { name: 'Lead', tools: ['Read'] });
  decisionOf = (reply) => (reply.startsWith('ASK:') ? reply.slice(4) : null);

  const noAsk = await makeSession(owner);
  const answeredInChat = await makeSession(owner);
  const hasOwnCard = await makeSession(owner);
  const dispatched = await makeSession(owner, noAsk);
  const asked = await makeSession(owner);
  const agentActor = { kind: 'agent', agentId: owner.agentId, sessionId: hasOwnCard } as const;
  await inBoardTransaction(owner.user, async (write) => {
    const task = await insertTask(write, agentActor, { title: 'own card' });
    await fileForOwner(write, agentActor, task, 'needs a call');
  });

  await readOwnerReply(closedRunOf(owner, noAsk, 'Done. The tests pass.'), replyModel);
  await readOwnerReply(closedRunOf(owner, answeredInChat, 'ASK:Chat decision'), replyModel);
  await readOwnerReply(closedRunOf(owner, hasOwnCard, 'ASK:Decision beside own card'), replyModel);
  await readOwnerReply(
    closedRunOf(owner, dispatched, 'ASK:Decision from a dispatched one'),
    replyModel,
  );
  await readOwnerReply(closedRunOf(owner, asked, 'ASK:First wording'), replyModel);
  // a second reply replaces the first: still one card, titled from the latest
  await readOwnerReply(closedRunOf(owner, asked, 'ASK:Ship the migration now?'), replyModel);

  // the owner's own message in the chat drops the pending card of that session
  const { dispatch, hubAttachOf } = await import('../modules/sessions/dispatch');
  await dispatch({
    userId: owner.user,
    sessionId: answeredInChat,
    text: 'Yes, go ahead.',
    revive: true,
    attach: hubAttachOf,
  });

  // the timers all have the same wait and fire in order: once the last one's card exists, every
  // earlier one has had its turn
  const cards = await until(async () => {
    const found = await waitingOf(owner.user);
    return found.some((card) => card.title === 'Ship the migration now?') ? found : undefined;
  });
  expect(cards.map((card) => card.title).toSorted()).toEqual([
    'Ship the migration now?',
    'own card',
  ]);
  expect(cards.find((card) => card.title === 'Ship the migration now?')?.notes).toContain(
    'ASK:Ship the migration now?',
  );
});

// Bug caught: a hub restart closing an open question as ended and, with it, the only copy of the
// decision the agent needed: no card in the Inbox. A session that already waits on the owner is not
// given a second card. Tier: Medium.
test('a restart files the open question of a session as a card, unless the session already waits on the owner', async () => {
  const owner: Owner = { user: await h.newUser(), accountId: 0, agentId: 0 };
  owner.accountId = await h.newAccount(owner.user);
  owner.agentId = await h.newAgent(owner.user, { name: 'Lead', tools: ['Read'] });
  const lost = await makeSession(owner);
  const hasOwnCard = await makeSession(owner);
  const agentActor = { kind: 'agent', agentId: owner.agentId, sessionId: hasOwnCard } as const;
  await inBoardTransaction(owner.user, async (write) => {
    const task = await insertTask(write, agentActor, { title: 'own card' });
    await fileForOwner(write, agentActor, task, 'needs a call');
  });
  for (const [sessionId, text] of [
    [lost, 'Restart lost this?'],
    [hasOwnCard, 'Already on a card?'],
  ] as const) {
    await sequelize.query(
      `INSERT INTO "sessionQuestions" ("id", "sessionId", "userId", "agentName", "kind", "text", "options")
       VALUES ($1, $2, $3, 'Lead', 'open', $4, '[]'::jsonb)`,
      { bind: [crypto.randomUUID(), sessionId, owner.user, text], type: QueryTypes.INSERT },
    );
  }

  await endOpenQuestions();

  const cards = await waitingOf(owner.user);
  expect(cards.map((card) => card.title).toSorted()).toEqual([
    'Question from Lead: Restart lost this?',
    'own card',
  ]);
});
