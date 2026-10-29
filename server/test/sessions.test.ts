import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { HookCallback } from '@anthropic-ai/claude-agent-sdk';
import { YinzerFlow } from 'yinzerflow';
import type Rule from '../database/models/Rules';
import type { RecordInjections } from '../modules/claude/context/globRules';
import type { RunOptions, SessionRef, startTurn } from '../modules/claude/execute';
import { composeSystemPrompt } from '../modules/claude/platformPrompt';
import { MODEL_DIMENSIONS } from '../modules/relevance/model';
import type { Embedder } from '../modules/relevance/embedder';
import { renderHeader, renderRule } from '../../shared/utils/libraryText';
import type { ContextBreakdown } from '../../shared/validation/ContextBreakdown';
import type { SessionEvent } from '../../shared/validation/SessionEvent';
import { freePort, openSocket, startHarness, TEST_ORIGIN, upgradeStatus } from './harness';
import type { Harness, SocketClient } from './harness';

/*
 * Sessions over the websocket (/api/v1/ws) and REST (/api/v1/sessions), through the real app and a
 * real database (harness.ts), with the agent runner replaced by a stub that streams a few events:
 * no real agent runs. Run with the compose stack up: see the harness header.
 *
 * Past the usual count on purpose: the route map, the upgrade gate, the registration helper,
 * session ownership and the launch checks are five separate High-tier contracts (authentication
 * and authorization), each tested at its edges; the whole flow is the one Medium-tier integration
 * test. The glob-rule hook (once per session, persisted) and the token counts' compare-and-set are
 * two more High-tier contracts (data integrity), tested at the end.
 */

interface RunnerCall {
  prompt: string;
  session: SessionRef;
  options: RunOptions;
}

const calls: Array<RunnerCall> = [];

// What every stub turn streams, in order, each stamped with the session's id.
const stubEvents = (sessionId: string): Array<SessionEvent> => [
  { type: 'thinking', block: 0, text: 'thinking it over', sessionId },
  { type: 'answer', block: 1, text: 'hello back', sessionId },
  { type: 'context', used: 10, max: 200_000, percent: 0, sessionId },
  { type: 'cost', turnUsd: 0, totalUsd: 0, sessionId },
  {
    type: 'turnEnd',
    resultUuid: crypto.randomUUID(),
    isError: false,
    cancelled: false,
    terminalReason: null,
    undelivered: [],
    sessionId,
  },
];

const stubRunner: typeof startTurn = (prompt, session, options, { emit }) => {
  calls.push({ prompt, session, options });
  const done = (async () => {
    // after dispatch has returned, as a real turn's first event is
    await Bun.sleep(5);
    for (const event of stubEvents(session.id)) emit(event);
    return {
      blocks: [],
      resultUuid: crypto.randomUUID(),
      isError: false,
      cancelled: false,
      terminalReason: null,
      turnUsd: 0,
      totalUsd: 0,
      contextUsed: 10,
      contextMax: 200_000,
      undelivered: [],
      systemPrompt: [],
    };
  })();
  return { send: () => null, cancel: () => undefined, done };
};

// Every text the token meter was asked to measure. The stand-in count is the text's length: any
// function of the text does, since what is checked is which text a stored count belongs to.
const measured: Array<string> = [];
const fakeCount = (text: string): number => text.length;
// While set, a measurement says it has its texts, then waits to be released, so a test can change
// the row in the middle of it.
let meterPause: { arrived: () => void; release: Promise<void> } | null = null;
const fakeMeasureTokens = async (texts: Array<string>): Promise<Array<number>> => {
  measured.push(...texts);
  if (meterPause !== null) {
    meterPause.arrived();
    await meterPause.release;
  }
  return texts.map(fakeCount);
};

let h: Harness;

beforeAll(async () => {
  h = await startHarness({ runner: stubRunner, measureTokens: fakeMeasureTokens });
}, 120_000);

afterAll(async () => {
  await h.stop();
}, 60_000);

const LIVENESS = 30_000;

// A user with a Claude account, a project and an agent attached to it.
const setUpUser = async (): Promise<{ user: number; projectId: number; agentId: number }> => {
  const user = await h.newUser();
  await h.newAccount(user);
  const project = await h.api(user, 'POST', '/api/v1/projects', { name: 'Work' });
  expect(project.status).toBe(201);
  const projectId = project.json.id as number;
  const agent = await h.api(user, 'POST', '/api/v1/agents', agentBody('Helper', [projectId]));
  expect(agent.status).toBe(201);
  return { user, projectId, agentId: agent.json.id as number };
};

const agentBody = (name: string, projectIds: Array<number>) => ({
  name,
  definition: `You are ${name}.`,
  defaultModel: 'haiku',
  defaultEffort: 'low',
  tools: ['Read'],
  ruleIds: [],
  runbookIds: [],
  projectIds,
});

const opened = async (client: SocketClient): Promise<SocketClient> => {
  await client.opened;
  return client;
};

// Starts a session on an open socket and waits for its first turn to end; returns its id.
const startSession = async (
  client: SocketClient,
  agentId: number,
  projectId: number,
): Promise<string> => {
  const before = client.received.length;
  client.send({ type: 'send', agentId, projectId, text: 'hello' });
  const end = await client.next(
    (m) => m.type === 'turnEnd' && !client.received.slice(0, before).includes(m),
  );
  return end.sessionId as string;
};

// The error answering the client's latest message, after its earlier messages.
const nextError = async (client: SocketClient): Promise<string> => {
  const before = client.received.length;
  const error = await client.next(
    (m) => m.type === 'error' && m.sessionId === undefined && client.received.indexOf(m) >= before,
  );
  return error.message as string;
};

// The text a hook's output adds to the conversation, or null when it adds none.
const addedText = (output: Awaited<ReturnType<HookCallback>>): string | null => {
  if (!('hookSpecificOutput' in output)) return null;
  const specific = output.hookSpecificOutput;
  if (specific?.hookEventName === 'PostToolUse' || specific?.hookEventName === 'UserPromptSubmit') {
    return specific.additionalContext ?? null;
  }
  return null;
};

const hookContext = { signal: new AbortController().signal };

// Calls the PostToolUse hook as the SDK does after a successful Read of `filePath` in the session,
// and returns the text it adds to the conversation, or null when it adds none.
const touch = async (
  hooks: RunOptions['hooks'] | null,
  sessionId: string,
  filePath: string,
): Promise<string | null> => {
  const callback = hooks?.PostToolUse?.[0]?.hooks[0];
  if (callback === undefined) throw new Error('no PostToolUse hook');
  return addedText(
    await callback(
      {
        hook_event_name: 'PostToolUse',
        session_id: sessionId,
        transcript_path: '',
        cwd: '/',
        tool_name: 'Read',
        tool_input: { file_path: filePath },
        tool_response: {},
        tool_use_id: crypto.randomUUID(),
      },
      undefined,
      hookContext,
    ),
  );
};

// Calls the UserPromptSubmit hook as the SDK does when the user's message `prompt` reaches the
// session, and returns the text it adds to the conversation, or null when it adds none.
const submit = async (
  hooks: RunOptions['hooks'] | null | undefined,
  sessionId: string,
  prompt: string,
): Promise<string | null> => {
  const callback = hooks?.UserPromptSubmit?.[0]?.hooks[0];
  if (callback === undefined) throw new Error('no UserPromptSubmit hook');
  return addedText(
    await callback(
      {
        hook_event_name: 'UserPromptSubmit',
        session_id: sessionId,
        transcript_path: '',
        cwd: '/',
        prompt,
        source: 'sdk',
      },
      undefined,
      hookContext,
    ),
  );
};

describe('a path with no route', () => {
  // High tier (authentication). Bug caught: the route map, an unsigned caller told 404 on a
  // made-up path and 401 on a real one, so probing reveals which routes exist.
  test(
    'answers 401 unsigned and 404 signed in',
    async () => {
      const unsigned = await fetch(`${h.baseUrl}/api/v1/no-such-route`);
      expect(unsigned.status).toBe(401);
      const signedIn = await h.api(await h.newUser(), 'GET', '/api/v1/no-such-route');
      expect(signedIn.status).toBe(404);
    },
    LIVENESS,
  );
});

describe('opening the session socket', () => {
  // High tier (authentication). Bug caught: an upgrade accepted from a foreign page (cross-site
  // websocket hijacking) or from nobody signed in, or a refusal whose status says the wrong thing
  // (401 is "sign in", 403 is "not from here").
  test.each([
    ['a wrong origin', 'signed-in', 'https://evil.example', 403],
    ['a lookalike origin', 'signed-in', `${TEST_ORIGIN}.evil.example`, 403],
    ['nobody signed in', 'anonymous', TEST_ORIGIN, 401],
    ['nobody signed in, no origin', 'anonymous', null, 401],
  ] as const)(
    'refuses %s',
    async (_case, who, origin, status) => {
      const user = await h.newUser();
      expect(await h.upgradeStatus(who === 'anonymous' ? null : user, { origin })).toBe(status);
    },
    LIVENESS,
  );

  // Paired with the refusals above: without them these would also pass if nothing could connect.
  // A client with no Origin header (curl, a bot, a backend such as the hub's own test client) is no
  // browser: only a browser can be made to use a visitor's cookies, and it always sends Origin. Bug
  // caught: that client locked out by an Origin check that stops nothing, since any client can send
  // whatever Origin it likes.
  test.each([
    ['a signed-in user from the allowed origin', TEST_ORIGIN],
    ['a signed-in client that sends no Origin header', null],
  ] as const)(
    'accepts %s',
    async (_case, origin) => {
      const client = await opened(h.connect(await h.newUser(), { origin }));
      client.send({ type: 'ping' });
      expect(await client.next((m) => m.type === 'pong')).toEqual({ type: 'pong' });
      await client.close();
    },
    LIVENESS,
  );

  // High tier (authentication). Bug caught: a websocket route open to anyone on an app without the
  // requireUser hook (a hook removed, or a route made public), because the helper stopped
  // authenticating on its own. A bare app has no hook, so only the helper can refuse here.
  test(
    'a route registered through the helper refuses a caller with no user without the hook',
    async () => {
      const { registerWsRoute } = await import('../transport/ws/register');
      const port = await freePort();
      const app = new YinzerFlow({
        port,
        host: '127.0.0.1',
        websocket: { allowedOrigins: [TEST_ORIGIN] },
      });
      registerWsRoute(app, {
        path: '/probe',
        allowedOrigins: [TEST_ORIGIN],
        handlers: {
          message: (ws) => {
            ws.send('{"type":"answered"}');
          },
        },
      });
      await app.listen();
      try {
        expect(await upgradeStatus(`ws://127.0.0.1:${port}/probe`, { origin: TEST_ORIGIN })).toBe(
          401,
        );
        const user = await h.newUser();
        const signedIn = await opened(
          openSocket(`ws://127.0.0.1:${port}/probe`, {
            origin: TEST_ORIGIN,
            'x-test-user': String(user),
          }),
        );
        await signedIn.close();
      } finally {
        await app.close();
      }
    },
    LIVENESS,
  );
});

describe("one user's session, reached by another", () => {
  let a: { user: number; projectId: number; agentId: number };
  let b: { user: number; projectId: number; agentId: number };
  let sessionId: string;
  let aSocket: SocketClient;
  let bSocket: SocketClient;

  beforeAll(async () => {
    [a, b] = await Promise.all([setUpUser(), setUpUser()]);
    aSocket = await opened(h.connect(a.user));
    bSocket = await opened(h.connect(b.user));
    sessionId = await startSession(aSocket, a.agentId, a.projectId);
  }, LIVENESS);

  afterAll(async () => {
    await Promise.all([aSocket.close(), bSocket.close()]);
  });

  // High tier (authorization, IDOR). Bug caught: a session, an agent or a turn of user A reachable
  // by user B who knows or guesses its id. Each refusal must also start no turn.
  test.each([
    ["resume A's session", () => ({ type: 'send', sessionId, text: 'hi' }), 'No such session'],
    ["cancel A's session", () => ({ type: 'cancel', sessionId }), 'No such session'],
    ["subscribe to A's session", () => ({ type: 'subscribe', sessionId }), 'No such session'],
    [
      "dispatch A's agent in B's project",
      () => ({ type: 'send', agentId: a.agentId, projectId: b.projectId, text: 'hi' }),
      'No such agent',
    ],
    [
      "dispatch A's agent in A's project",
      () => ({ type: 'send', agentId: a.agentId, projectId: a.projectId, text: 'hi' }),
      'No such agent',
    ],
    [
      "dispatch B's agent in A's project",
      () => ({ type: 'send', agentId: b.agentId, projectId: a.projectId, text: 'hi' }),
      'No such project for this agent',
    ],
  ])(
    'B cannot %s',
    async (_case, message, refusal) => {
      const runs = calls.length;
      bSocket.send(message());
      expect(await nextError(bSocket)).toBe(refusal);
      expect(calls.length).toBe(runs);
    },
    LIVENESS,
  );

  // High tier (authorization). Bug caught: a refused subscribe that still joins the channel, so
  // B receives A's live turn.
  test(
    "B receives none of A's events after trying to subscribe",
    async () => {
      bSocket.send({ type: 'subscribe', sessionId });
      await nextError(bSocket);
      aSocket.send({ type: 'send', sessionId, text: 'again' });
      await aSocket.next(
        (m) =>
          m.type === 'turnEnd' &&
          aSocket.received.filter((x) => x.type === 'turnEnd').indexOf(m) === 1,
      );
      // frames to one socket arrive in order, so once the pong is here anything published before it is too
      bSocket.send({ type: 'ping' });
      await bSocket.next((m) => m.type === 'pong');
      expect(bSocket.received.filter((m) => m.sessionId === sessionId)).toEqual([]);
    },
    LIVENESS,
  );

  // High tier (authorization). Bug caught: user A's rule or runbook injected into user B's agent's
  // prompt, or A's GLOB rule sent to B's agent when it touches a matching file, whether B attaches
  // it through the API or an agent's id list holds it some other way (the loader dropping its
  // userId filter).
  test(
    "A's rules and runbooks never reach B's agent",
    async () => {
      const rule = await h.api(a.user, 'POST', '/api/v1/rules', {
        name: 'Secret rule',
        description: 'd',
        content: 'secretrule',
        trigger: { by: 'ALWAYS' },
      });
      const globRule = await h.api(a.user, 'POST', '/api/v1/rules', {
        name: 'Secret glob rule',
        description: 'd',
        content: 'secretglob',
        trigger: { by: 'GLOB', globs: ['**/*.ts'] },
      });
      const runbook = await h.api(a.user, 'POST', '/api/v1/runbooks', {
        name: 'Secret runbook',
        description: 'secretrunbook',
        content: 'c',
      });
      const ruleIds = [rule.json.id as number, globRule.json.id as number];
      const runbookIds = [runbook.json.id as number];
      const attach = await h.api(b.user, 'PUT', `/api/v1/agents/${b.agentId}`, {
        ...agentBody('Helper', [b.projectId]),
        ruleIds,
      });
      expect(attach.status).toBe(404);

      const { buildRunOptions } = await import('../modules/sessions/runOptions');
      const agent = await h.api(b.user, 'GET', `/api/v1/agents/${b.agentId}`);
      const forged = await buildRunOptions(
        { ...agent.json, userId: b.user, ruleIds, runbookIds },
        h.workspaceRoot,
        't',
      );
      expect(forged.context).toEqual([]);
      expect(forged.hooks).toBeUndefined();
      // the same ids are injected for their owner, so the empty list above is the filter's doing
      const own = await buildRunOptions(
        { ...agent.json, userId: a.user, ruleIds, runbookIds },
        h.workspaceRoot,
        't',
      );
      expect(own.context.map((part) => part.source)).toEqual(['runbookIndex', 'alwaysRules']);
      expect(await touch(own.hooks, sessionId, `${h.workspaceRoot}/x.ts`)).toContain('secretglob');
    },
    LIVENESS,
  );

  // High tier (authorization). Bug caught: REST reading or listing another user's session, or
  // answering in a way that tells a probe the id exists.
  test(
    "B cannot read or list A's session over REST",
    async () => {
      const theirs = await h.api(b.user, 'GET', `/api/v1/sessions/${sessionId}`);
      const missing = await h.api(b.user, 'GET', `/api/v1/sessions/${crypto.randomUUID()}`);
      expect(theirs.status).toBe(404);
      expect(theirs.json).toEqual(missing.json);
      const list = await h.api(b.user, 'GET', '/api/v1/sessions');
      expect(list.status).toBe(200);
      expect(list.json).toEqual([]);
      expect((await h.api(a.user, 'GET', `/api/v1/sessions/${sessionId}`)).status).toBe(200);
    },
    LIVENESS,
  );
});

describe('the launch checks', () => {
  // High tier (authorization). Bug caught: an agent run in a project it was never given, or kept
  // running in one after it was taken away or after the agent was deleted, through a resume that
  // skips the launch check. Each refusal must start no turn.
  test.each([
    ['a project not attached to the agent', 'unattached'],
    ['a resume after the project was detached', 'detached'],
    ['a resume after the agent was deleted', 'deleted'],
  ] as const)(
    'refuses %s',
    async (_case, kind) => {
      const u = await setUpUser();
      const socket = await opened(h.connect(u.user));
      try {
        let message: object;
        let refusal: string;
        if (kind === 'unattached') {
          const other = await h.api(u.user, 'POST', '/api/v1/projects', { name: 'Other' });
          message = { type: 'send', agentId: u.agentId, projectId: other.json.id, text: 'hi' };
          refusal = 'No such project for this agent';
        } else {
          const sessionId = await startSession(socket, u.agentId, u.projectId);
          const change =
            kind === 'detached'
              ? await h.api(u.user, 'PUT', `/api/v1/agents/${u.agentId}`, agentBody('Helper', []))
              : await h.api(u.user, 'DELETE', `/api/v1/agents/${u.agentId}`);
          expect(change.status).toBeLessThan(300);
          message = { type: 'send', sessionId, text: 'still there?' };
          refusal =
            kind === 'detached'
              ? 'No such project for this agent'
              : "This session's agent or project no longer exists";
        }
        const runs = calls.length;
        socket.send(message);
        expect(await nextError(socket)).toBe(refusal);
        expect(calls.length).toBe(runs);
      } finally {
        await socket.close();
      }
    },
    LIVENESS,
  );
});

describe('a conversation over the session socket', () => {
  // Medium tier (the dispatch flow). Bug caught: events lost, reordered or missing their session
  // id on the way from the runner to the client, a session row written without its owner, agent,
  // project or title, a second message that starts a fresh conversation, or runs another agent, in
  // another folder or under another title, instead of resuming, or a turn run with no title, which
  // makes the CLI spend an API call of its own on one every turn.
  test(
    'streams a turn in order, then resumes the same session in the same agent and project',
    async () => {
      const u = await setUpUser();
      const socket = await opened(h.connect(u.user));
      const sessionId = await startSession(socket, u.agentId, u.projectId);
      expect(socket.received.filter((m) => m.sessionId === sessionId)).toEqual(
        stubEvents(sessionId).map((event) =>
          event.type === 'turnEnd' ? { ...event, resultUuid: expect.any(String) } : event,
        ),
      );

      socket.send({ type: 'send', sessionId, text: 'and again' });
      await socket.next(
        (m) =>
          m.type === 'turnEnd' &&
          socket.received.filter((x) => x.type === 'turnEnd').indexOf(m) === 1,
      );

      const [first, second] = calls.filter((c) => c.session.id === sessionId);
      expect(first?.session.resume).toBe(false);
      expect(second?.session.resume).toBe(true);
      expect(second?.prompt).toBe('and again');
      expect(second?.session.accountId).toBe(first?.session.accountId);
      expect(second?.options).toEqual(first?.options);
      // an agent with no runbooks is sent its definition and no runbooks section
      expect(first?.options).toMatchObject({
        model: 'haiku',
        effort: 'low',
        tools: ['Read'],
        systemPrompt: 'You are Helper.',
        title: 'hello',
        context: [],
      });
      expect(first?.options.cwd.startsWith(h.workspaceRoot)).toBe(true);

      const row = await h.api(u.user, 'GET', `/api/v1/sessions/${sessionId}`);
      expect(row.json).toMatchObject({
        id: sessionId,
        agentId: u.agentId,
        projectId: u.projectId,
        title: 'hello',
      });
      await socket.close();
    },
    LIVENESS,
  );
});

describe("an agent's runbooks and rules in its system prompt", () => {
  // The agent's rules, by trigger. Each rule's content carries a word found nowhere else.
  const ruleBodies = [
    {
      name: 'Zeta replies',
      content: 'Begin every reply with zetaword.',
      trigger: { by: 'ALWAYS' },
    },
    {
      name: 'Alpha tone',
      content: 'Keep a calm tone.\n\nNever use alphaword.',
      trigger: { by: 'ALWAYS' },
    },
    {
      name: 'Glob rule',
      content: 'Only for globword files.',
      trigger: { by: 'GLOB', globs: ['*.md'] },
    },
    {
      name: 'Relevance rule',
      content: 'Only when relevantword matters.',
      trigger: { by: 'RELEVANCE' },
    },
  ];

  // A user with a project, two runbooks and two ALWAYS rules each saved out of name order, a GLOB
  // and a RELEVANCE rule, and an agent using all of them.
  const setUpRunbooks = async (): Promise<{
    user: number;
    projectId: number;
    agentId: number;
    runbookIds: Array<number>;
    // in the order of ruleBodies
    ruleIds: Array<number>;
  }> => {
    const u = await setUpUser();
    const runbookIds: Array<number> = [];
    for (const name of ['Zulu deploys', 'Alpha backups']) {
      const runbook = await h.api(u.user, 'POST', '/api/v1/runbooks', {
        name,
        description: `How ${name} are done`,
        content: `Body of ${name} with the word bodyonly${runbookIds.length}`,
      });
      expect(runbook.status).toBe(201);
      runbookIds.push(runbook.json.id as number);
    }
    const ruleIds: Array<number> = [];
    for (const rule of ruleBodies) {
      const saved = await h.api(u.user, 'POST', '/api/v1/rules', {
        ...rule,
        description: `About ${rule.name}`,
      });
      expect(saved.status).toBe(201);
      ruleIds.push(saved.json.id as number);
    }
    const agent = await h.api(u.user, 'PUT', `/api/v1/agents/${u.agentId}`, {
      ...agentBody('Helper', [u.projectId]),
      runbookIds,
      ruleIds,
    });
    expect(agent.status).toBe(200);
    return { ...u, runbookIds, ruleIds };
  };

  // The one system prompt the model would be sent, composed from what the runner was given by
  // the same function startTurn uses, and the injected parts it was made from.
  const promptOf = async (u: {
    user: number;
    projectId: number;
    agentId: number;
  }): Promise<{ options: RunOptions; text: string }> => {
    const socket = await opened(h.connect(u.user));
    try {
      const sessionId = await startSession(socket, u.agentId, u.projectId);
      const call = calls.find((c) => c.session.id === sessionId);
      if (call === undefined) throw new Error('the runner was not called');
      const { text } = composeSystemPrompt(call.options.systemPrompt, call.options.context);
      return { options: call.options, text };
    } finally {
      await socket.close();
    }
  };

  // Medium tier (the dispatch flow). Bug caught: an agent's runbooks or ALWAYS rules never reach the
  // turn, reach it out of name order, ahead of the definition or rules ahead of runbooks (which
  // reorders the cached prefix), a rule cut short, a runbook carrying its body, which this session
  // cannot see by design, a GLOB or RELEVANCE rule leaking into the prompt, or a rules section sent
  // for an agent that has no ALWAYS rule.
  test(
    'sends the definition, the runbook names by name, then the ALWAYS rules in full by name, nothing else',
    async () => {
      const u = await setUpRunbooks();
      const { options, text } = await promptOf(u);
      expect(options.systemPrompt).toBe('You are Helper.');
      const order = [
        'You are Helper.',
        '## Runbooks',
        'Alpha backups',
        'How Alpha backups are done',
        'Zulu deploys',
        'How Zulu deploys are done',
        '## Rules',
        'Alpha tone',
        'Keep a calm tone.\n\nNever use alphaword.',
        'Zeta replies',
        'Begin every reply with zetaword.',
      ].map((needle) => text.indexOf(needle));
      expect(order.every((at) => at >= 0)).toBe(true);
      expect(order).toEqual([...order].sort((a, b) => a - b));
      for (const absent of [
        'bodyonly',
        'Glob rule',
        'globword',
        'Relevance rule',
        'relevantword',
      ]) {
        expect(text).not.toContain(absent);
      }
      // saved Zulu and Zeta first, so name order is the reverse of the order they were saved in
      const [zeta, alpha, glob, relevance] = u.ruleIds;
      expect(options.context).toMatchObject([
        { source: 'runbookIndex', runbookIds: [...u.runbookIds].reverse() },
        { source: 'alwaysRules', ruleIds: [alpha, zeta] },
      ]);

      // the same agent left with only its GLOB and RELEVANCE rules has no rules section at all
      const onlyTriggered = await h.api(u.user, 'PUT', `/api/v1/agents/${u.agentId}`, {
        ...agentBody('Helper', [u.projectId]),
        runbookIds: u.runbookIds,
        ruleIds: [glob, relevance],
      });
      expect(onlyTriggered.status).toBe(200);
      const without = await promptOf(u);
      expect(without.options.context.map((part) => part.source)).toEqual(['runbookIndex']);
      expect(without.text).not.toContain('## Rules');
      expect(without.text).not.toContain('zetaword');
      expect(without.text).not.toContain('alphaword');
    },
    LIVENESS,
  );

  // High tier (data integrity between what is stored and what is sent). Bug caught: the count
  // worker measures a runbook's header or an ALWAYS rule as one text and the turn is sent another,
  // so the stored headerTokens or contentTokens silently stops describing what the model receives,
  // or a renamed rule keeps the count of its old name.
  test(
    "stores as a runbook's headerTokens and a rule's contentTokens the count of the exact text sent",
    async () => {
      const u = await setUpRunbooks();
      const { measureRow } = await import('../modules/library/tokenCounts');
      // measureRow measures [header, content]; each entry is the text one count is stored for
      const measure = async (table: 'rules' | 'runbooks', id: number, which: 0 | 1) => {
        measured.length = 0;
        await measureRow(table, id);
        return measured[which] ?? '';
      };
      const headers = new Map<number, string>();
      for (const id of u.runbookIds) headers.set(id, await measure('runbooks', id, 0));
      const [zeta, alpha] = u.ruleIds;
      const always = [alpha ?? 0, zeta ?? 0];
      const contents = new Map<number, string>();
      for (const id of always) contents.set(id, await measure('rules', id, 1));

      const { options, text } = await promptOf(u);
      const sentLines = text.split('\n');
      for (const id of u.runbookIds) {
        const header = headers.get(id) ?? '';
        expect(sentLines).toContain(header);
        const stored = await h.api(u.user, 'GET', `/api/v1/runbooks/${id}`);
        expect(stored.json.headerTokens).toBe(fakeCount(header));
      }
      // the rules section is its introduction, then exactly the measured texts, in the order sent
      const rulesPart = options.context.find((part) => part.source === 'alwaysRules');
      expect(rulesPart?.text.endsWith(always.map((id) => contents.get(id)).join('\n\n'))).toBe(
        true,
      );
      for (const id of always) {
        const stored = await h.api(u.user, 'GET', `/api/v1/rules/${id}`);
        expect(stored.json.contentTokens).toBe(fakeCount(contents.get(id) ?? ''));
      }

      // a rename changes the text sent, so the stored count is dropped and measured on the new one
      const renamed = await h.api(u.user, 'PUT', `/api/v1/rules/${zeta}`, {
        ...ruleBodies[0],
        name: 'Zeta replies renamed',
        description: 'About Zeta replies',
      });
      expect(renamed.json.contentTokens).toBeNull();
      const remeasured = await measure('rules', zeta ?? 0, 1);
      expect((await promptOf(u)).text).toContain(remeasured);
      const stored = await h.api(u.user, 'GET', `/api/v1/rules/${zeta}`);
      expect(stored.json.contentTokens).toBe(fakeCount(remeasured));
    },
    LIVENESS,
  );

  // Medium tier (the agent GET). Bug caught: the breakdown drifting from what a turn is sent: a
  // part the turn sends missing from it or out of order, an ALWAYS rule counted at less than its
  // full content, a runbook counted with its body, a GLOB or RELEVANCE rule counted up front, or a
  // total that is not the sum of its items.
  test(
    "the agent's GET lists what a turn sends in order, with a total that is the sum of the items",
    async () => {
      const u = await setUpRunbooks();
      const { measureMissing } = await import('../modules/library/tokenCounts');
      await measureMissing();
      const { options } = await promptOf(u);
      const get = async (): Promise<ContextBreakdown> =>
        (await h.api(u.user, 'GET', `/api/v1/agents/${u.agentId}`)).json.contextBreakdown;

      const b = await get();
      expect(b.items.map((item) => item.kind)).toEqual([
        'tools',
        'cli',
        'hub',
        'agent',
        'runbooks',
        'rules',
        'environment',
      ]);
      expect(b.complete).toBe(true);
      const counts = b.items.map((item) => item.tokens ?? Number.NaN);
      expect(b.upFrontTokens).toBe(counts.reduce((sum, n) => sum + n, 0));
      expect(b.items.map((item) => item.runningTokens)).toEqual(
        counts.map((_n, i) => counts.slice(0, i + 1).reduce((sum, n) => sum + n, 0)),
      );

      // the entries are the very parts the dispatched turn was given, in the same order
      const entryIds = (kind: string): Array<number> =>
        (b.items.find((item) => item.kind === kind)?.entries ?? []).map((entry) => entry.id);
      expect(options.context).toMatchObject([
        { source: 'runbookIndex', runbookIds: entryIds('runbooks') },
        { source: 'alwaysRules', ruleIds: entryIds('rules') },
      ]);
      // an ALWAYS rule is counted in full, a runbook by its header line alone
      const [zeta, alpha, glob, relevance] = ruleBodies;
      expect(b.items.find((item) => item.kind === 'rules')?.entries?.map((e) => e.tokens)).toEqual([
        fakeCount(renderRule(alpha ?? ruleBodies[0]!)),
        fakeCount(renderRule(zeta ?? ruleBodies[0]!)),
      ]);
      expect(
        b.items.find((item) => item.kind === 'runbooks')?.entries?.map((e) => e.tokens),
      ).toEqual(
        ['Alpha backups', 'Zulu deploys'].map((name) =>
          fakeCount(renderHeader({ name, description: `How ${name} are done` })),
        ),
      );

      // the GLOB and RELEVANCE rules are on demand, and add nothing to the total up front
      expect(
        b.onDemand.rules.map(({ name, trigger, globs }) => ({ name, trigger, globs })),
      ).toEqual([
        { name: 'Glob rule', trigger: 'GLOB', globs: ['*.md'] },
        { name: 'Relevance rule', trigger: 'RELEVANCE', globs: undefined },
      ]);
      for (const [rule, onDemand] of [glob, relevance].map(
        (r, i) => [r, b.onDemand.rules[i]] as const,
      )) {
        expect(onDemand?.tokens).toBeGreaterThan(fakeCount(renderRule(rule ?? ruleBodies[0]!)));
      }
      expect(b.onDemand.complete).toBe(true);
      const [zetaId, alphaId] = u.ruleIds;
      const onlyAlways = await h.api(u.user, 'PUT', `/api/v1/agents/${u.agentId}`, {
        ...agentBody('Helper', [u.projectId]),
        runbookIds: u.runbookIds,
        ruleIds: [zetaId, alphaId],
      });
      expect(onlyAlways.status).toBe(200);
      const without = await get();
      expect(without.onDemand.rules).toEqual([]);
      expect(without.upFrontTokens).toBe(b.upFrontTokens);

      // computed on read: the list leaves it out
      const list = await h.api(u.user, 'GET', '/api/v1/agents');
      expect(list.json[0]).not.toHaveProperty('contextBreakdown');
    },
    LIVENESS,
  );

  // Medium tier (the agent GET). Bug caught: a count not measured yet reported as 0, so an agent
  // whose rule has not been measured looks smaller than it is and nothing says the total is short.
  test(
    'a count not measured yet is reported pending and the total says it is incomplete',
    async () => {
      const u = await setUpUser();
      const rule = await h.api(u.user, 'POST', '/api/v1/rules', {
        name: 'Fresh rule',
        description: 'd',
        content: 'Just saved.',
        trigger: { by: 'ALWAYS' },
      });
      const saved = await h.api(u.user, 'PUT', `/api/v1/agents/${u.agentId}`, {
        ...agentBody('Helper', [u.projectId]),
        ruleIds: [rule.json.id],
      });
      expect(saved.status).toBe(200);
      const get = async (): Promise<ContextBreakdown> =>
        (await h.api(u.user, 'GET', `/api/v1/agents/${u.agentId}`)).json.contextBreakdown;

      const pending = await get();
      expect(pending.complete).toBe(false);
      const rules = pending.items.find((item) => item.kind === 'rules');
      expect(rules?.tokens).toBeNull();
      expect(rules?.entries?.[0]?.tokens).toBeNull();
      // a pending item adds nothing to the total, which is then the measured items only
      const known = pending.items.reduce((sum, item) => sum + (item.tokens ?? 0), 0);
      expect(pending.upFrontTokens).toBe(known);

      const { measureMissing } = await import('../modules/library/tokenCounts');
      await measureMissing();
      const measured = await get();
      expect(measured.complete).toBe(true);
      expect(measured.items.find((item) => item.kind === 'rules')?.tokens).toBeGreaterThan(0);
    },
    LIVENESS,
  );
});

describe('glob-triggered rules', () => {
  // A user with sessions to touch files in, and the hook factory over their rules with the real
  // record.
  let u: { user: number; projectId: number; agentId: number };
  let socket: SocketClient;
  const cwd = '/workspaces/glob-project';

  beforeAll(async () => {
    u = await setUpUser();
    socket = await opened(h.connect(u.user));
  }, LIVENESS);

  afterAll(async () => {
    await socket.close();
  });

  const newSession = async (): Promise<string> => startSession(socket, u.agentId, u.projectId);

  // Saves the rules as the user and returns them loaded the way buildRunOptions loads them, in the
  // order given.
  const saveRules = async (
    rules: Array<{ name: string; content: string; trigger: object }>,
  ): Promise<Array<Rule>> => {
    const ids: Array<number> = [];
    for (const rule of rules) {
      const saved = await h.api(u.user, 'POST', '/api/v1/rules', { ...rule, description: 'd' });
      expect(saved.status).toBe(201);
      ids.push(saved.json.id as number);
    }
    const { findRulesByIds } = await import('../modules/library/rules');
    const loaded = await findRulesByIds(u.user, ids);
    return ids.map((id) => {
      const rule = loaded.find((row) => row.id === id);
      if (rule === undefined) throw new Error(`rule ${id} not loaded`);
      return rule;
    });
  };

  const hooksFor = async (
    rules: Array<Rule>,
    record?: RecordInjections,
  ): Promise<RunOptions['hooks'] | null> => {
    const { globRules } = await import('../modules/claude/context/globRules');
    const { recordRuleInjections } = await import('../modules/sessions/ruleInjections');
    return globRules(rules, cwd, record ?? recordRuleInjections);
  };

  // High tier (data integrity). Bug caught: a rule sent for a file its globs do not cover, for a
  // file outside the project (a sibling folder sharing the name as a prefix, a path climbing out
  // with ..), or not sent for a file at the project root, which `**/` must cover.
  test.each([
    ['a .ts file at the project root', `${cwd}/a.ts`, true],
    ['a .ts file in a nested folder', `${cwd}/src/deep/b.ts`, true],
    ['a file no glob matches', `${cwd}/notes.md`, false],
    ['a .ts file outside the project', '/elsewhere/a.ts', false],
    ['a .ts file in a sibling folder sharing the prefix', `${cwd}-other/a.ts`, false],
    ['a .ts path climbing out of the project', `${cwd}/../other/a.ts`, false],
  ] as const)(
    'touching %s',
    async (_case, filePath, sent) => {
      const rules = await saveRules([
        {
          name: `TS ${crypto.randomUUID()}`,
          content: 'tsword',
          trigger: { by: 'GLOB', globs: ['**/*.ts'] },
        },
      ]);
      const text = await touch(await hooksFor(rules), await newSession(), filePath);
      if (sent) expect(text).toContain('tsword');
      else expect(text).toBeNull();
    },
    LIVENESS,
  );

  // High tier (data integrity). Bug caught: a rule sent again on a later match in the same session,
  // or again after a resume (a new process, so a new hook with nothing in memory), or never sent
  // in a second session because the record is not per session.
  test(
    'sends a rule once per session, a resumed one included, and again in another session',
    async () => {
      const [rule] = await saveRules([
        { name: 'TS once', content: 'onceword', trigger: { by: 'GLOB', globs: ['**/*.ts'] } },
      ]);
      if (rule === undefined) throw new Error('no rule');
      const first = await newSession();
      const hooks = await hooksFor([rule]);
      expect(await touch(hooks, first, `${cwd}/a.ts`)).toBe(renderRule(rule));
      expect(await touch(hooks, first, `${cwd}/b.ts`)).toBeNull();
      expect(await touch(await hooksFor([rule]), first, `${cwd}/a.ts`)).toBeNull();
      const second = await newSession();
      expect(await touch(await hooksFor([rule]), second, `${cwd}/a.ts`)).toBe(renderRule(rule));
    },
    LIVENESS,
  );

  // High tier (data integrity). Bug caught: several rules matched by one touch sent out of name
  // order (or in a locale's order), in a format other than the one an ALWAYS rule is sent and
  // measured in, or a rule of another trigger sent by the hook.
  test(
    'sends every matching rule in name order, joined by a blank line, and only GLOB rules',
    async () => {
      // saved Zeta first, so name order is not the order they were saved or loaded in
      const [zeta, always, alpha] = await saveRules([
        { name: 'Zeta ts', content: 'zetats', trigger: { by: 'GLOB', globs: ['**/*.ts'] } },
        { name: 'Always ts', content: 'alwaysts', trigger: { by: 'ALWAYS' } },
        { name: 'Alpha ts', content: 'alphats', trigger: { by: 'GLOB', globs: ['*.md', '*.ts'] } },
      ]);
      if (zeta === undefined || always === undefined || alpha === undefined) {
        throw new Error('rules not saved');
      }
      const hooks = await hooksFor([zeta, always, alpha]);
      const text = await touch(hooks, await newSession(), `${cwd}/a.ts`);
      expect(text).toBe([renderRule(alpha), renderRule(zeta)].join('\n\n'));
    },
    LIVENESS,
  );

  // High tier (data integrity). Bug caught: a record that fails either breaking the turn (the hook
  // throws) or sending the rule unrecorded, so it is sent again at the next match.
  test(
    'sends nothing when the record fails, and the rule at the next match that records it',
    async () => {
      const rules = await saveRules([
        { name: 'TS failing', content: 'failword', trigger: { by: 'GLOB', globs: ['**/*.ts'] } },
      ]);
      const session = await newSession();
      const failing = await hooksFor(rules, async () => {
        throw new Error('the database is gone');
      });
      expect(await touch(failing, session, `${cwd}/a.ts`)).toBeNull();
      expect(await touch(await hooksFor(rules), session, `${cwd}/a.ts`)).toContain('failword');
    },
    LIVENESS,
  );
});

describe('relevance-triggered rules', () => {
  const authBody = {
    name: 'Authentication standards',
    description:
      'Applies when building or changing anything that signs users in, issues sessions or tokens, or checks who is calling',
    content: 'Hash passwords with argon2id, never a fast hash. Mark: relevanceauthword.',
    trigger: { by: 'RELEVANCE' },
  };
  const dependencyBody = {
    name: 'Dependency policy',
    description:
      'Applies when adding, upgrading, pinning or removing a package, library or other third-party dependency',
    content: 'Pin exact versions and commit the lockfile. Mark: relevancedependencyword.',
    trigger: { by: 'RELEVANCE' },
  };

  // A user, and an agent using the RELEVANCE rules in `bodies`, saved in order; returns their ids.
  const setUpAgent = async (
    bodies: Array<typeof authBody>,
  ): Promise<{ user: number; projectId: number; agentId: number; ruleIds: Array<number> }> => {
    const u = await setUpUser();
    const ruleIds: Array<number> = [];
    for (const body of bodies) {
      const saved = await h.api(u.user, 'POST', '/api/v1/rules', body);
      expect(saved.status).toBe(201);
      ruleIds.push(saved.json.id as number);
    }
    const agent = await h.api(u.user, 'PUT', `/api/v1/agents/${u.agentId}`, {
      ...agentBody('Helper', [u.projectId]),
      ruleIds,
    });
    expect(agent.status).toBe(200);
    return { ...u, ruleIds };
  };

  // Starts a session of the agent through the socket and returns its id with the options the
  // runner was given for it.
  const newSession = async (u: {
    user: number;
    projectId: number;
    agentId: number;
  }): Promise<{ sessionId: string; options: RunOptions }> => {
    const socket = await opened(h.connect(u.user));
    try {
      const sessionId = await startSession(socket, u.agentId, u.projectId);
      const call = calls.find((c) => c.session.id === sessionId);
      if (call === undefined) throw new Error('the runner was not called');
      return { sessionId, options: call.options };
    } finally {
      await socket.close();
    }
  };

  // A unit vector along one axis: two of the same axis are identical, two of different axes unrelated.
  const axis = (i: number): Float32Array =>
    Float32Array.from({ length: MODEL_DIMENSIONS }, (_, k) => (k === i ? 1 : 0));

  // Stands in for the model where a test is about what is done with a vector, not which one. It
  // names the real recipe so that rows other tests embedded for real are not stale to it.
  const stubEmbedder = async (): Promise<Embedder> => {
    const { transformersEmbedder } = await import('../modules/relevance/embedder');
    return {
      recipe: transformersEmbedder.recipe,
      embedQuery: async () => axis(0),
      embedRule: async () => [axis(0)],
    };
  };

  // Medium tier (the dispatch flow, with the real model). Bug caught: a RELEVANCE rule that never
  // reaches a message it is about ("build the login endpoint" shares no word with "Authentication
  // standards"), reaches the system prompt instead of the turn, is sent again on every later
  // message of the same session, is not sent in a new session, or is sent before it is embedded.
  test(
    'sends a rule once per session when a message is relevant, in no system prompt',
    async () => {
      const u = await setUpAgent([authBody, dependencyBody]);
      const first = await newSession(u);
      expect(first.options.hooks?.PostToolUse).toBeUndefined();
      expect(first.options.context).toEqual([]);

      // saved, not yet embedded: the rule cannot match yet
      expect(
        await submit(first.options.hooks, first.sessionId, 'build the login endpoint'),
      ).toBeNull();

      const { embedMissing } = await import('../modules/library/ruleEmbeddings');
      expect((await embedMissing()).failed).toEqual([]);
      const text = await submit(first.options.hooks, first.sessionId, 'build the login endpoint');
      expect(text).toContain('### Authentication standards');
      expect(text).toContain('relevanceauthword');
      expect(text).not.toContain('relevancedependencyword');

      // the same session: already in the conversation, so not again; another rule still comes
      expect(
        await submit(first.options.hooks, first.sessionId, 'now add a password reset to the login'),
      ).toBeNull();
      expect(
        await submit(
          first.options.hooks,
          first.sessionId,
          'upgrade lodash to the latest major version',
        ),
      ).toContain('relevancedependencyword');

      // another session of the same agent starts with nothing sent
      const second = await newSession(u);
      expect(
        await submit(second.options.hooks, second.sessionId, 'build the login endpoint'),
      ).toContain('relevanceauthword');
    },
    LIVENESS,
  );

  // High tier (the turn must survive its own helper). Bug caught: a failure while matching (the
  // model failing to load, the database) breaking the user's turn, or recording a rule as sent
  // that was not, so it is never sent.
  test(
    'sends nothing, and does not throw, when matching fails, and the rule at the next message',
    async () => {
      const u = await setUpAgent([authBody]);
      const { sessionId, options } = await newSession(u);
      const { embedMissing, loadRuleVectors } = await import('../modules/library/ruleEmbeddings');
      const { relevanceRules } = await import('../modules/claude/context/relevanceRules');
      const { recordRuleInjections } = await import('../modules/sessions/ruleInjections');
      const { findRulesByIds } = await import('../modules/library/rules');
      const stub = await stubEmbedder();
      await embedMissing(new Set(), stub);
      const rules = await findRulesByIds(u.user, u.ruleIds);
      const hooksWith = (embedder: Pick<Embedder, 'embedQuery' | 'recipe'>) =>
        relevanceRules(rules, {
          embedder,
          loadVectors: loadRuleVectors,
          record: recordRuleInjections,
        });

      const failing = hooksWith({
        recipe: stub.recipe,
        embedQuery: async () => {
          throw new Error('the model did not load');
        },
      });
      expect(await submit(failing, sessionId, 'build the login endpoint')).toBeNull();
      expect(await submit(hooksWith(stub), sessionId, 'build the login endpoint')).toContain(
        'relevanceauthword',
      );
      expect(options.hooks?.UserPromptSubmit).toBeDefined();
    },
    LIVENESS,
  );

  // High tier (data integrity, authorization). Bug caught: a slow embedding of old text storing its
  // vector on a rule that was edited meanwhile (it is then matched on text it no longer holds and
  // nothing embeds it again), a vector of another recipe compared with this recipe's queries, or
  // one user's vectors loaded for another's rule ids.
  test(
    'stores no vector for text edited mid-embedding, and loads vectors only to their owner and recipe',
    async () => {
      const u = await setUpAgent([{ ...authBody, name: 'Edited while embedding' }]);
      const [ruleId = 0] = u.ruleIds;
      const stub = await stubEmbedder();
      let arrived: () => void = () => undefined;
      const reached = new Promise<void>((resolve) => {
        arrived = resolve;
      });
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const slow: Embedder = {
        ...stub,
        embedRule: async (rule) => {
          if (rule.name === 'Edited while embedding') {
            arrived();
            await gate;
          }
          return stub.embedRule(rule);
        },
      };
      const { embedMissing, loadRuleVectors } = await import('../modules/library/ruleEmbeddings');
      const pending = embedMissing(new Set(), slow);
      await reached;
      const edit = await h.api(u.user, 'PUT', `/api/v1/rules/${ruleId}`, {
        ...authBody,
        name: 'Edited while embedding',
        content: 'Rewritten while its old text was being embedded.',
      });
      expect(edit.status).toBe(200);
      release();
      await pending;
      expect(await loadRuleVectors(u.user, [ruleId], stub.recipe)).toEqual([]);

      expect((await embedMissing(new Set(), stub)).failed).toEqual([]);
      expect(await loadRuleVectors(u.user, [ruleId], stub.recipe)).toHaveLength(1);
      expect(await loadRuleVectors(u.user, [ruleId], 'another recipe')).toEqual([]);
      const stranger = await h.newUser();
      expect(await loadRuleVectors(stranger, [ruleId], stub.recipe)).toEqual([]);
    },
    LIVENESS,
  );
});

describe('token counts measured while the text changes', () => {
  // High tier (data integrity). Bug caught: the compare-and-set in tokenCounts.ts lost, so a slow
  // measurement of the old text stores its count on the edited row, where it describes text the row
  // no longer holds and nothing ever measures it again (the worker only measures nulls). The
  // runbook case also catches the opposite: a count whose text did not change thrown away.
  test.each([
    ['a renamed rule', 'rules', { headerTokens: null, contentTokens: null }],
    ['a runbook whose body changed', 'runbooks', { headerTokens: 'kept', contentTokens: null }],
  ] as const)(
    'stores nothing on %s, and the next measurement lands',
    async (_case, table, expected) => {
      const u = await setUpUser();
      const body =
        table === 'rules'
          ? { name: 'Counted', description: 'd', content: 'c', trigger: { by: 'ALWAYS' } }
          : { name: 'Counted', description: 'd', content: 'c' };
      const saved = await h.api(u.user, 'POST', `/api/v1/${table}`, body);
      const path = `/api/v1/${table}/${saved.json.id}`;
      const edit =
        table === 'rules' ? { ...body, name: 'Counted again' } : { ...body, content: 'c2' };
      const { measureRow } = await import('../modules/library/tokenCounts');

      const arrived = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      meterPause = { arrived: arrived.resolve, release: release.promise };
      const measuring = measureRow(table, saved.json.id as number);
      await arrived.promise;
      meterPause = null;
      expect((await h.api(u.user, 'PUT', path, edit)).status).toBe(200);
      release.resolve();
      await measuring;

      const counts = async (): Promise<unknown> => {
        const row = (await h.api(u.user, 'GET', path)).json;
        return { headerTokens: row.headerTokens, contentTokens: row.contentTokens };
      };
      expect(await counts()).toEqual({
        headerTokens: expected.headerTokens === 'kept' ? fakeCount(renderHeader(body)) : null,
        contentTokens: null,
      });

      // the same measuring, uninterrupted, stores the counts of the edited text
      await measureRow(table, saved.json.id as number);
      expect(await counts()).toEqual({
        headerTokens: fakeCount(renderHeader(edit)),
        contentTokens: fakeCount(table === 'rules' ? renderRule(edit) : edit.content),
      });
    },
    LIVENESS,
  );
});
