import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { YinzerFlow } from 'yinzerflow';
import type { RunOptions, SessionRef, startTurn } from '../modules/claude/execute';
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
 * test at the end.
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

let h: Harness;

beforeAll(async () => {
  h = await startHarness({ runner: stubRunner });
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
  // id on the way from the runner to the client, a session row written without its owner, agent or
  // project, or a second message that starts a fresh conversation, or runs another agent or in
  // another folder, instead of resuming.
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
      expect(first?.options).toMatchObject({
        model: 'haiku',
        effort: 'low',
        tools: ['Read'],
        systemPrompt: 'You are Helper.',
      });
      expect(first?.options.cwd.startsWith(h.workspaceRoot)).toBe(true);

      const row = await h.api(u.user, 'GET', `/api/v1/sessions/${sessionId}`);
      expect(row.json).toMatchObject({ id: sessionId, agentId: u.agentId, projectId: u.projectId });
      await socket.close();
    },
    LIVENESS,
  );
});
