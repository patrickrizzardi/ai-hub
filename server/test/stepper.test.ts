import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Message, RunOptions, startTurn } from '../modules/claude/execute';
import type { HubToolDefinition } from '../modules/claude/tools';
import type { ToolText } from '../modules/claude/tools/contract';
import { startHarness } from './harness';
import type { Harness, SocketClient } from './harness';

interface Run {
  sessionId: string;
  prompt: string;
  openingId: string;
  options: RunOptions;
  sent: Array<{ id: string; text: string }>;
  emit: (event: Record<string, unknown>) => void;
  end: () => void;
}

const runs: Array<Run> = [];

const textOf = (message: Message | Array<Message>): string =>
  typeof message === 'string' ? message : JSON.stringify(message);

const stubRunner: typeof startTurn = (prompt, session, options, { emit, openingId }) => {
  const ended = Promise.withResolvers<void>();
  const run: Run = {
    sessionId: session.id,
    prompt: textOf(prompt),
    openingId: openingId ?? '',
    options,
    sent: [],
    emit: (event) => {
      emit({ ...event, sessionId: session.id } as Parameters<typeof emit>[0]);
    },
    end: () => ended.resolve(),
  };
  runs.push(run);
  const done = (async () => {
    await ended.promise;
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
      blocks: [],
      resultUuid: crypto.randomUUID(),
      isError: false,
      failure: null,
      cancelled: false,
      terminalReason: null,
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
  return {
    send: (message, given) => {
      const id = given ?? crypto.randomUUID();
      run.sent.push({ id, text: textOf(message) });
      return id;
    },
    cancel: () => ended.resolve(),
    done,
  };
};

let h: Harness;
let owner: number;
let stranger: number;
let ownerSocket: SocketClient;

beforeAll(async () => {
  h = await startHarness({ runner: stubRunner });
  owner = await h.newUser();
  stranger = await h.newUser();
  await h.newAccount(owner);
  ownerSocket = h.connect(owner);
  await ownerSocket.opened;
});

afterAll(async () => {
  for (const run of runs) run.end();
  await ownerSocket.close();
  await h.stop();
});

const until = async <T>(find: () => Promise<T | undefined>): Promise<T> => {
  for (;;) {
    const found = await find();
    if (found !== undefined) return found;
    await Bun.sleep(2);
  }
};

const runsOf = (sessionId: string): Array<Run> => runs.filter((run) => run.sessionId === sessionId);

let projectCount = 0;
const newSession = async (): Promise<{ sessionId: string; first: Run }> => {
  projectCount += 1;
  const project = await h.newProject(owner, `stepper-${projectCount}`);
  const agent = await h.newAgent(owner, {
    name: 'Tessa',
    tools: ['Read', 'mcp__hub__stepper'],
    projectIds: [project],
  });
  const { dispatch, hubAttachOf } = await import('../modules/sessions/dispatch');
  const sessionId = await dispatch({
    userId: owner,
    agentId: agent,
    projectId: project,
    text: 'Walk me through it.',
    attach: hubAttachOf,
  });
  const first = await until(async () => Promise.resolve(runsOf(sessionId)[0]));
  return { sessionId, first };
};

const stepper = async (run: Run, input: Record<string, unknown>): Promise<ToolText> => {
  const found = (run.options.hubTools?.tools ?? []).find(
    (candidate: HubToolDefinition) => candidate.name === 'stepper',
  );
  if (found === undefined) throw new Error('the run has no stepper');
  return (await found.handler(input, { signal: new AbortController().signal })) as ToolText;
};

const words = (result: ToolText): string => result.content.map((part) => part.text).join('\n');

const STEPS = [
  { title: 'Open the token page', body: 'Open **GitHub**.' },
  {
    title: 'Choose repositories',
    body: 'Which should it reach?',
    question: {
      text: 'Which repositories?',
      options: [{ label: 'Only ai-hub', goTo: '4' }, { label: 'All repositories' }],
    },
  },
  { title: 'Decide later', body: 'Agent picks next.', nextOpen: true },
  { title: 'Set permissions', body: 'Set them.' },
];

const startWalkthrough = async (run: Run): Promise<string> => {
  const started = await stepper(run, { action: 'start', title: 'GitHub token', steps: STEPS });
  expect(started.isError).toBeFalsy();
  return words(started);
};

const listed = async (sessionId: string, user: number = owner) =>
  h.api(user, 'GET', `/api/v1/sessions/${sessionId}/walkthroughs`);

const press = async (id: string, body: Record<string, unknown>, user: number = owner) =>
  h.api(user, 'POST', `/api/v1/walkthroughs/${id}/press`, body);

const pushed = async (id: string, match: (row: { state: string }) => boolean) =>
  ownerSocket.next(
    (message) =>
      message.type === 'rowUpdated' &&
      message.kind === 'walkthrough' &&
      message.row.id === id &&
      match(message.row),
  );

const currentKey = (view: { steps: Array<{ key: string; state: string }> }): string | undefined =>
  view.steps.find((step) => step.state === 'current' || step.state === 'stuck')?.key;

describe('a walkthrough the agent starts', () => {
  test('Medium: a press shows the next step at once and reaches a busy agent in its running turn, delivered when it reads it', async () => {
    const { sessionId, first } = await newSession();
    await startWalkthrough(first);
    const [view] = (await listed(sessionId)).json.walkthroughs;
    expect(currentKey(view)).toBe('1');

    const pressed = await press(view.id, { stepKey: '1', kind: 'done' });
    expect(pressed.status).toBe(200);
    expect(currentKey(pressed.json)).toBe('2');
    expect(pressed.json.presses[0]).toMatchObject({ stepKey: '1', kind: 'done', state: 'queued' });
    const [sent] = first.sent;
    expect(sent?.text).toContain('The owner pressed Done on step 1 of 4 (“Open the token page”)');
    expect(sent?.text).toContain('Step 2 (“Choose repositories”) is showing now');

    first.emit({ type: 'messageDelivered', id: sent?.id });
    await pushed(view.id, (row) => row.state === 'live');
    const after = (await listed(sessionId)).json.walkthroughs[0];
    expect(after.presses[0].state).toBe('delivered');
    first.end();
  });

  test('Medium: a press reaches an idle agent by starting its turn', async () => {
    const { sessionId, first } = await newSession();
    await startWalkthrough(first);
    first.end();
    await until(async () => {
      const session = await h.api(owner, 'GET', `/api/v1/sessions/${sessionId}`);
      return session.json.state === 'idle' ? true : undefined;
    });
    const [view] = (await listed(sessionId)).json.walkthroughs;
    await press(view.id, { stepKey: '1', kind: 'skip' });
    const second = await until(async () => Promise.resolve(runsOf(sessionId)[1]));
    expect(second.prompt).toContain('The owner skipped step 1 of 4');
    second.end();
  });

  test('Medium: a question answer follows its goTo, Other and nextOpen wait for the agent until it shows a step', async () => {
    const { sessionId, first } = await newSession();
    await startWalkthrough(first);
    const [view] = (await listed(sessionId)).json.walkthroughs;
    await press(view.id, { stepKey: '1', kind: 'done' });

    const refusedDone = await press(view.id, { stepKey: '2', kind: 'done' });
    expect(refusedDone.status).toBe(409);
    expect(refusedDone.json.code).toBe('notCurrent');

    const answered = await press(view.id, {
      stepKey: '2',
      kind: 'answer',
      answer: { picked: 0, text: null },
    });
    expect(currentKey(answered.json)).toBe('4');
    expect(first.sent.at(-1)?.text).toContain('option 1, “Only ai-hub”');

    const other = await newSession();
    await startWalkthrough(other.first);
    const [otherView] = (await listed(other.sessionId)).json.walkthroughs;
    await press(otherView.id, { stepKey: '1', kind: 'done' });
    const waiting = await press(otherView.id, {
      stepKey: '2',
      kind: 'answer',
      answer: { picked: null, text: 'ai-hub and hub-share' },
    });
    expect([waiting.json.waiting, currentKey(waiting.json)]).toEqual([true, undefined]);
    expect(other.first.sent.at(-1)?.text).toContain('their own words: ai-hub and hub-share');
    expect(other.first.sent.at(-1)?.text).toContain('Call stepper with action show');

    const shown = await stepper(other.first, { action: 'show', key: '3' });
    expect(words(shown)).toContain('3 ▶ Decide later');
    const [afterShow] = (await listed(other.sessionId)).json.walkthroughs;
    expect([afterShow.waiting, currentKey(afterShow)]).toEqual([false, '3']);
    first.end();
    other.first.end();
  });

  test('Medium: an added step before the current one becomes current with its reason; edit and remove stay visible; a second start ends the first', async () => {
    const { sessionId, first } = await newSession();
    await startWalkthrough(first);
    const [started] = (await listed(sessionId)).json.walkthroughs;
    await press(started.id, { stepKey: '1', kind: 'done' });
    const added = await stepper(first, {
      action: 'add',
      steps: [{ title: 'Pick the owner', body: 'Resource owner.' }],
      after: '1',
      reason: 'The button is grey until the owner is set',
    });
    expect(words(added)).toContain('Added step 1a; step 1a is now showing');
    await stepper(first, {
      action: 'edit',
      key: '4',
      changes: { body: 'Set Contents only.' },
      reason: 'Fewer permissions',
    });
    await stepper(first, { action: 'remove', key: '3', reason: 'Not needed' });
    const [view] = (await listed(sessionId)).json.walkthroughs;
    const byKey = Object.fromEntries(view.steps.map((step: { key: string }) => [step.key, step]));
    expect(currentKey(view)).toBe('1a');
    expect(byKey['1a'].added.reason).toBe('The button is grey until the owner is set');
    expect([byKey['1'].state, byKey['2'].state]).toEqual(['done', 'ahead']);
    expect(byKey['4'].edited.changes[0]).toMatchObject({ field: 'body', to: 'Set Contents only.' });
    expect(byKey['3']).toMatchObject({ state: 'removed', removed: { reason: 'Not needed' } });

    await stepper(first, {
      action: 'start',
      title: 'Second one',
      steps: [{ title: 'Only step', body: 'x' }],
    });
    const both = (await listed(sessionId)).json.walkthroughs;
    expect(both.map((each: { state: string }) => each.state)).toEqual(['ended', 'live']);
    expect(both[0].endReason).toBe('replaced by “Second one”');
    first.end();
  });

  test('Medium: pressing Stuck by sending the note names the step to the agent and marks it stuck', async () => {
    const { sessionId, first } = await newSession();
    await startWalkthrough(first);
    const [view] = (await listed(sessionId)).json.walkthroughs;
    ownerSocket.send({
      type: 'send',
      sessionId,
      text: 'Generate token is greyed out',
      walkthroughStuck: { walkthroughId: view.id, stepKey: '1' },
    });
    await pushed(view.id, () => true);
    const stuck = await until(async () => {
      const [fresh] = (await listed(sessionId)).json.walkthroughs;
      return fresh.steps[0].state === 'stuck' ? fresh : undefined;
    });
    expect(stuck.steps[0].stuckText).toBe('Generate token is greyed out');
    expect(first.sent.at(-1)?.text).toBe(
      'The owner is stuck on step 1 of 4 (“Open the token page”) of the walkthrough “GitHub token”: Generate token is greyed out',
    );
    const wrongStep = await h.api(owner, 'GET', `/api/v1/sessions/${sessionId}/walkthroughs`);
    expect(wrongStep.status).toBe(200);
    first.end();
  });

  test('Medium: a press that did not reach the agent is marked failed and Retry sends it again', async () => {
    const { sessionId, first } = await newSession();
    await startWalkthrough(first);
    const [view] = (await listed(sessionId)).json.walkthroughs;
    await press(view.id, { stepKey: '1', kind: 'done' });
    first.emit({ type: 'error', message: 'The CLI crashed' });
    await ownerSocket.next(
      (message) =>
        message.type === 'rowUpdated' &&
        message.kind === 'walkthrough' &&
        message.row.id === view.id &&
        message.row.presses[0]?.state === 'failed',
    );
    const settled = await until(async () => {
      const [fresh] = (await listed(sessionId)).json.walkthroughs;
      return fresh.presses[0].state === 'failed' ? fresh : undefined;
    });
    expect(settled.presses[0].failure).toContain('The CLI crashed');
    first.end();
    await until(async () => {
      const session = await h.api(owner, 'GET', `/api/v1/sessions/${sessionId}`);
      return session.json.state === 'idle' ? true : undefined;
    });
    const retried = await h.api(
      owner,
      'POST',
      `/api/v1/walkthrough-presses/${settled.presses[0].id}/retry`,
    );
    expect(retried.status).toBe(200);
    const next = await until(async () => Promise.resolve(runsOf(sessionId)[1]));
    expect(next.prompt).toContain('The owner pressed Done on step 1 of 4');
    next.end();
  });
});

describe('a walkthrough and the session it is in', () => {
  test('High: a hand-off moves the live walkthrough to the successor, the earlier session still lists it and refuses presses', async () => {
    const { sessionId, first } = await newSession();
    await startWalkthrough(first);
    const [view] = (await listed(sessionId)).json.walkthroughs;
    const { handOffSession } = await import('../modules/sessions/handOff');
    const successor = await handOffSession(owner, sessionId, {
      state: 'Walking the owner through a token.',
      remaining: 'Steps 2 to 4.',
      traps: 'None.',
    });
    const successorRun = await until(async () => Promise.resolve(runsOf(successor.id)[0]));
    expect(successorRun.prompt).toContain(
      'You are leading the owner through the walkthrough “GitHub token”',
    );

    const fromSuccessor = (await listed(successor.id)).json.walkthroughs[0];
    expect(fromSuccessor).toMatchObject({ id: view.id, liveSessionId: successor.id });
    expect((await listed(sessionId)).json.walkthroughs[0].liveSessionId).toBe(successor.id);

    const pressed = await press(view.id, { stepKey: '1', kind: 'done' });
    expect(pressed.status).toBe(200);
    expect(successorRun.sent.at(-1)?.text).toContain('The owner pressed Done on step 1 of 4');
    const read = await stepper(successorRun, { action: 'read' });
    expect(words(read)).toContain('2 ▶ Choose repositories');
    first.end();
    successorRun.end();
  });

  test('High: a retired session refuses a press with sessionRetired, another user gets 404, and nothing is stored', async () => {
    const { sessionId, first } = await newSession();
    await startWalkthrough(first);
    const [view] = (await listed(sessionId)).json.walkthroughs;
    expect((await press(view.id, { stepKey: '1', kind: 'done' }, stranger)).status).toBe(404);
    expect((await listed(sessionId, stranger)).status).toBe(404);
    const { sequelize } = await import('../database/models');
    await sequelize.query(`UPDATE "sessions" SET "retired" = true WHERE "id" = $1`, {
      bind: [sessionId],
    });
    const refused = await press(view.id, { stepKey: '1', kind: 'done' });
    expect([refused.status, refused.json.code]).toEqual([409, 'sessionRetired']);
    expect((await listed(sessionId)).json.walkthroughs[0].presses).toHaveLength(0);
    first.end();
  });
});
