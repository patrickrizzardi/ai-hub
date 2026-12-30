import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { HookCallback, SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk';
import * as v from 'valibot';
import { YinzerFlow } from 'yinzerflow';
import type Rule from '../database/models/Rules';
import Session from '../database/models/Session';
import type { RecordInjections } from '../modules/claude/context/globRules';
import {
  libraryNote,
  libraryItems,
  toDelivered,
  withLibraryNote,
} from '../modules/claude/context/libraryNote';
import { withRules } from '../modules/claude/context/relevanceRules';
import type { RunOptions, SessionRef, startTurn, TurnPrompt } from '../modules/claude/execute';
import { composeSystemPrompt } from '../modules/claude/platformPrompt';
import { PickFailure } from '../modules/relevance/picker';
import { HAND_OFF_NOW_TEXT, wakeUpMessage } from '../modules/sessions/hubMessage';
import { INTERRUPT_NOTE_BLOCK } from '../modules/sessions/interruptNote';
import type { IndexedRule, PickAnswer, RulePicker } from '../modules/relevance/picker';
import { renderHeader, renderRule } from '../../shared/utils/libraryText';
import { alwaysOnHubTools } from '../../shared/validation/Claude';
import type { ContextBreakdown } from '../../shared/validation/ContextBreakdown';
import type { SessionEvent } from '../../shared/validation/SessionEvent';
import { SessionRequestsSchema } from '../../shared/validation/SessionRequest';
import { SessionRunsSchema } from '../../shared/validation/Run';
import {
  SessionBulkRetireResultSchema,
  SessionTreeEntrySchema,
  SessionViewSchema,
} from '../../shared/validation/Session';
import type { SessionView } from '../../shared/validation/Session';
import { TranscriptSchema } from '../../shared/validation/Transcript';
import {
  CONSTRUCTION_ONLY_PORT,
  listenOnFreePort,
  openSocket,
  startHarness,
  TEST_ORIGIN,
  upgradeStatus,
} from './harness';
import type { Harness, SocketClient } from './harness';
import { standInSession } from './signInStandIn';
import { settleHubWork } from './settleHubWork';
import { bashIdleHooks } from '../modules/bashIdle/hook';
import { unwrapNote } from '../modules/notes/errors';
import { textOf } from '../modules/claude/turnInput';
import type { Message } from '../modules/claude/turnInput';

/*
 * Sessions over the websocket (/api/v1/ws) and REST (/api/v1/sessions), through the real app and a
 * real database (harness.ts), with the agent runner replaced by a stub that streams a few events:
 * no real agent runs. Run with the compose stack up: see the harness header.
 *
 * Past the usual count on purpose: the route map, the upgrade gate, the registration helper,
 * session ownership and the launch checks are five separate High-tier contracts (authentication
 * and authorization), each tested at its edges; the whole flow is the one Medium-tier integration
 * test. The glob-rule hook (once per session, persisted) and the token counts' compare-and-set are
 * two more High-tier contracts (data integrity), tested at the end. The relevance picker's place in
 * dispatch is one Medium-tier flow tested as one scenario per way the hub treats a message
 * differently (picked, skipped, failed, mid-turn, after the turn ended), with the relevance picker
 * replaced by a fake: the model call is the one part the hub does not own. A session's request list
 * is one more Medium-tier endpoint, tested once with its authorization negative. A session's state,
 * outcome and runs are one Medium-tier flow, and the list, children and tree reads one more; their
 * authorization negative joins the REST one above.
 */

interface RunnerCall {
  prompt: TurnPrompt;
  session: SessionRef;
  options: RunOptions;
  // ids of earlier messages the first message carries (ExecuteExtras.carried)
  carried: Array<string>;
  // the id the first message is stamped with (ExecuteExtras.openingId)
  openingId: string | undefined;
}

const calls: Array<RunnerCall> = [];

// What every stub turn streams, in order, each stamped with the session's id; a cancelled turn
// ends cancelled, listing what it never delivered.
const stubEvents = (
  sessionId: string,
  {
    cancelled = false,
    undelivered = [],
  }: { cancelled?: boolean; undelivered?: Array<string> } = {},
): Array<SessionEvent> => [
  { type: 'thinking', block: 0, text: 'thinking it over', sessionId },
  { type: 'answer', block: 1, text: 'hello back', sessionId },
  { type: 'context', used: 10, max: 200_000, percent: 0, sessionId },
  { type: 'cost', turnUsd: 0, totalUsd: 0, sessionId },
  {
    type: 'turnEnd',
    resultUuid: crypto.randomUUID(),
    isError: false,
    cancelled,
    terminalReason: cancelled ? 'aborted_tools' : null,
    undelivered,
    durationMs: 0,
    inputTokens: 0,
    outputTokens: 0,
    sessionId,
  },
];

// A turn whose newest message (the last block of a first message of several) starts with HOLD
// stays open until the test releases it, keeping every message sent into it; cancel then ends it
// cancelled, with what was sent into it undelivered, as a stop before the next tool boundary does.
// One whose message also holds IGNORES_CANCEL finishes only when released, as a turn that ended on
// its own just as the cancel was sent, before folding in what was sent into it, which it then lists
// undelivered. Any other turn ends on its own a moment after it starts.
const HOLD = 'HOLD';
const IGNORES_CANCEL = 'ignores cancel';
const FAILS_WHEN_RELEASED = 'fails when released';
interface HeldTurn {
  sent: Array<string>;
  // the ids send() gave the messages in `sent`
  ids: Array<string>;
  release: () => void;
  cancelled: () => boolean;
}
const held = new Map<string, HeldTurn>();

const newestText = (prompt: TurnPrompt): string =>
  typeof prompt === 'string' ? prompt : textOf(prompt.at(-1) ?? '');

const stubRunner: typeof startTurn = (
  prompt,
  session,
  options,
  { emit, carried = [], openingId },
) => {
  calls.push({ prompt, session, options, carried, openingId });
  const sent: Array<string> = [];
  const ids: Array<string> = [];
  const released = Promise.withResolvers<boolean>();
  let cancelRequested = false;
  const text = newestText(prompt);
  if (text.startsWith(HOLD)) {
    held.set(session.id, {
      sent,
      ids,
      release: () => {
        released.resolve(false);
      },
      cancelled: () => cancelRequested,
    });
  } else {
    released.resolve(false);
  }
  const cancel = (): void => {
    cancelRequested = true;
    if (!text.includes(IGNORES_CANCEL)) released.resolve(true);
  };
  let finished = false;
  const done = (async () => {
    // after dispatch has returned, as a real turn's first event is
    await Bun.sleep(5);
    const cancelled = await released.promise;
    finished = true;
    if (text.includes(FAILS_WHEN_RELEASED)) throw new Error('the run failed');
    const undelivered = cancelled || text.includes(IGNORES_CANCEL) ? ids : [];
    for (const event of stubEvents(session.id, { cancelled, undelivered })) emit(event);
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
      undelivered: undelivered.map((id, i) => ({ id, text: sent[i] ?? '' })),
      systemPrompt: [],
      contextNudgeTokens: 0,
      contextNudged: false,
    };
  })();
  // the id the caller gives, as the real send() stamps it, else a new one
  const send = (message: Message, given?: string): string | null => {
    if (finished) return null;
    const id = given ?? crypto.randomUUID();
    sent.push(textOf(message));
    ids.push(id);
    return id;
  };
  return { send, cancel, done };
};

// The relevance picker's stand-in: it records what it was shown and answers as `pickWith` says,
// nothing picked unless a test says otherwise.
type PickWith = (
  message: string,
  rules: Array<IndexedRule>,
  signal: AbortSignal,
) => Promise<PickAnswer>;
const pickNothing: PickWith = async () => ({ ruleIds: [], model: null, usage: null });
let pickWith: PickWith = pickNothing;
const picks: Array<{ message: string; ruleIds: Array<number> }> = [];
const PICK_TIMEOUT_MS = 200;
let pickNoteIds: Array<number> = [];
const fakePicker: RulePicker = {
  model: 'fake-picker',
  timeoutMs: PICK_TIMEOUT_MS,
  pick: async (message, rules, signal, { notes }) => {
    picks.push({ message, ruleIds: rules.map((rule) => rule.id) });
    const answer = await pickWith(message, rules, signal);
    return notes.length === 0 ? answer : { ...answer, noteIds: pickNoteIds };
  },
};

// Every text the stand-in CLI was asked to count, but the meter's one-character probe. The count is
// the text's length, which the prefix the meter subtracts is measured against.
const measured: Array<string> = [];
const METER_PROBE = 'a';
const fakeCount = (text: string): number => text.length;
// While set, a measurement says it has its texts, then waits to be released, so a test can change
// the row in the middle of it.
let meterPause: { arrived: () => void; release: Promise<void> } | null = null;
const fakeCountPrompt = async (text: string): Promise<number> => {
  if (text !== METER_PROBE) measured.push(text);
  if (meterPause !== null) {
    meterPause.arrived();
    await meterPause.release;
  }
  return fakeCount(text);
};

let h: Harness;

beforeAll(async () => {
  h = await startHarness({
    runner: stubRunner,
    tokenCounts: { prompt: fakeCountPrompt },
    picker: fakePicker,
  });
});

afterAll(async () => {
  await h.stop();
});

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
  roleIds: [],
  excludedRuleIds: [],
  excludedRunbookIds: [],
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
  const callsBefore = calls.length;
  client.send({ type: 'send', agentId, projectId, text: 'hello' });
  const end = await client.next(
    (m) =>
      m.type === 'turnEnd' &&
      m.sessionId === calls.slice(callsBefore).find((call) => call.prompt === 'hello')?.session.id,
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
  return specific?.hookEventName === 'PostToolUse' ? (specific.additionalContext ?? null) : null;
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

describe('a path with no route', () => {
  // High tier (authentication). Bug caught: the route map, an unsigned caller told 404 on a
  // made-up path and 401 on a real one, so probing reveals which routes exist.
  test('answers 401 unsigned and 404 signed in', async () => {
    const unsigned = await fetch(`${h.baseUrl}/api/v1/no-such-route`);
    expect(unsigned.status).toBe(401);
    const signedIn = await h.api(await h.newUser(), 'GET', '/api/v1/no-such-route');
    expect(signedIn.status).toBe(404);
  });
});

describe('the health route', () => {
  // Medium tier (an endpoint). Bug caught: the check left behind authentication (the compose
  // healthcheck sends no credentials, so the container would be unhealthy forever), or the public
  // list widened to more than the one path, or a body that carries anything beyond ok.
  test('answers 200 { ok: true } with no sign-in while the routes beside it stay protected', async () => {
    const health = await fetch(`${h.baseUrl}/api/v1/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });
    expect((await fetch(`${h.baseUrl}/api/v1/sessions`)).status).toBe(401);
    expect((await fetch(`${h.baseUrl}/api/v1/health/other`)).status).toBe(401);
  });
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
  ] as const)('refuses %s', async (_case, who, origin, status) => {
    const user = await h.newUser();
    expect(await h.upgradeStatus(who === 'anonymous' ? null : user, { origin })).toBe(status);
  });

  // Paired with the refusals above: without them these would also pass if nothing could connect.
  // A client with no Origin header (curl, a bot, a backend such as the hub's own test client) is no
  // browser: only a browser can be made to use a visitor's cookies, and it always sends Origin. Bug
  // caught: that client locked out by an Origin check that stops nothing, since any client can send
  // whatever Origin it likes.
  test.each([
    ['a signed-in user from the allowed origin', TEST_ORIGIN],
    ['a signed-in client that sends no Origin header', null],
  ] as const)('accepts %s', async (_case, origin) => {
    const client = await opened(h.connect(await h.newUser(), { origin }));
    client.send({ type: 'ping' });
    expect(await client.next((m) => m.type === 'pong')).toEqual({ type: 'pong' });
    await client.close();
  });

  // High tier (authentication). Bug caught: a websocket route open to anyone on an app where no hook
  // signed the caller in (requireUser removed, or the route made public), because the helper stopped
  // refusing on its own. This app's one hook stores a user as requireUser does but never refuses, so
  // only the helper can refuse here.
  test('a route registered through the helper refuses a caller no hook signed in', async () => {
    const { registerWsRoute } = await import('../transport/ws/register');
    const app = new YinzerFlow({
      port: CONSTRUCTION_ONLY_PORT,
      host: '127.0.0.1',
      websocket: { allowedOrigins: [TEST_ORIGIN] },
    });
    app.beforeAll([
      (ctx) => {
        const user = ctx.request.headers['x-test-user'];
        if (user !== undefined) {
          ctx.state['userId'] = Number(user);
          ctx.state['session'] = standInSession(Number(user));
        }
        return undefined;
      },
    ]);
    registerWsRoute(app, {
      path: '/probe',
      allowedOrigins: [TEST_ORIGIN],
      handlers: {
        message: (ws) => {
          ws.send('{"type":"answered"}');
        },
      },
    });
    const port = await listenOnFreePort(app);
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
  });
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
  });

  afterAll(async () => {
    await Promise.all([aSocket.close(), bSocket.close()]);
  });

  // High tier (authorization, IDOR). Bug caught: a session, an agent or a turn of user A reachable
  // by user B who knows or guesses its id. Each refusal must also start no turn.
  test.each([
    ["resume A's session", () => ({ type: 'send', sessionId, text: 'hi' }), 'No such session'],
    ["cancel A's session", () => ({ type: 'cancel', sessionId }), 'No such session'],
    [
      "subscribe to A's session",
      () => ({ type: 'subscribe', sessionIds: [sessionId] }),
      'No such session',
    ],
    [
      "dispatch A's agent in B's project",
      () => ({ type: 'send', agentId: a.agentId, projectId: b.projectId, text: 'hi' }),
      'No such agent',
    ],
    [
      "interrupt A's session",
      () => ({ type: 'send', sessionId, text: 'hi', interrupt: true }),
      'No such session',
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
  ])('B cannot %s', async (_case, message, refusal) => {
    const runs = calls.length;
    bSocket.send(message());
    expect(await nextError(bSocket)).toBe(refusal);
    expect(calls.length).toBe(runs);
  });

  // High tier (authorization), and the bug that shipped. Bug caught: a refused subscribe that still
  // joins the channel, so another user receives A's live turn; one of A's ids in a batch refusing
  // the subscriber's own ids with it; and a tree of more than 30 sessions subscribed one frame
  // each, which the message rate limit (30 per 10 s) answers by closing the connection with 1008
  // on every open. A user of its own, so B's session list stays empty for the REST test below.
  test("a batch of 41 of C's sessions and one of A's joins only C's, and C stays connected", async () => {
    const c = await setUpUser();
    const [cSocket, cOther] = await Promise.all([
      opened(h.connect(c.user)),
      opened(h.connect(c.user)),
    ]);
    const live = await startSession(cOther, c.agentId, c.projectId);
    const { default: Session } = await import('../database/models/Session');
    const { accountId } = await Session.findByPk(live, { rejectOnEmpty: true });
    const seeded = Array.from({ length: 40 }, () => crypto.randomUUID());
    await Session.bulkCreate(
      seeded.map((id) => ({ id, accountId, userId: c.user, agentId: c.agentId })),
    );
    const own = [live, ...seeded];

    cSocket.send({
      type: 'subscribe',
      sessionIds: [...own.slice(0, 20), sessionId, ...own.slice(20)],
    });
    const joined = await cSocket.next((m) => m.type === 'subscribed');
    expect(joined.sessionIds).toEqual(own);
    expect((await cSocket.next((m) => m.type === 'error')).message).toBe('No such session');

    aSocket.send({ type: 'send', sessionId, text: 'again' });
    cOther.send({ type: 'send', sessionId: live, text: 'again' });
    await aSocket.next(
      (m) =>
        m.type === 'turnEnd' &&
        aSocket.received.filter((x) => x.type === 'turnEnd').indexOf(m) === 1,
    );
    // an event of one of C's batched sessions, which cSocket joined by the subscribe alone
    await cSocket.next((m) => m.type === 'turnEnd' && m.sessionId === live);
    // frames to one socket arrive in order, so once the pong is here anything published before it is too
    cSocket.send({ type: 'ping' });
    await cSocket.next((m) => m.type === 'pong');
    expect(cSocket.received.filter((m) => m.sessionId === sessionId)).toEqual([]);
    expect(cSocket.socket.readyState).toBe(WebSocket.OPEN);
    await Promise.all([cSocket.close(), cOther.close()]);
  });

  // High tier (authorization). Bug caught: user A's rule or runbook injected into user B's agent's
  // prompt, A's GLOB rule sent to B's agent when it touches a matching file, or A's RELEVANCE rule
  // in the index B's relevance picker is shown (and so sent with B's message), whether B attaches
  // it through the API or an agent's id list holds it some other way (a loader dropping its userId
  // filter).
  test("A's rules and runbooks never reach B's agent", async () => {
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
    const relevanceRule = await h.api(a.user, 'POST', '/api/v1/rules', {
      name: 'Secret relevance rule',
      description: 'Applies when anything at all is asked',
      content: 'secretrelevance',
      trigger: { by: 'RELEVANCE' },
    });
    const runbook = await h.api(a.user, 'POST', '/api/v1/runbooks', {
      name: 'Secret runbook',
      description: 'secretrunbook',
      content: 'c',
    });
    const ruleIds = [
      rule.json.id as number,
      globRule.json.id as number,
      relevanceRule.json.id as number,
    ];
    const runbookIds = [runbook.json.id as number];
    const attach = await h.api(b.user, 'PUT', `/api/v1/agents/${b.agentId}`, {
      ...agentBody('Helper', [b.projectId]),
      ruleIds,
    });
    expect(attach.status).toBe(404);

    // A's project rule, which reaches every session in A's project by itself
    const projectRule = await h.api(a.user, 'POST', '/api/v1/rules', {
      name: 'Secret project rule',
      description: 'd',
      content: 'secretproject',
      trigger: { by: 'ALWAYS' },
      projectId: a.projectId,
    });
    expect(projectRule.status).toBe(201);

    const { buildRunOptions } = await import('../modules/sessions/runOptions');
    const { loadContextRows, loadRelevanceRules } =
      await import('../modules/claude/context/loadContext');
    const agent = await h.api(b.user, 'GET', `/api/v1/agents/${b.agentId}`);
    const forgedAgent = { ...agent.json, userId: b.user, ruleIds, runbookIds };
    // B's agent with A's ids, in a session that names A's project
    const forged = await buildRunOptions(forgedAgent, h.workspaceRoot, 't', {
      sessionId: crypto.randomUUID(),
      hubTools: null,
      lineContext: [],
      mode: 'work',
      rows: unwrapNote(await loadContextRows(forgedAgent, a.projectId)),
    });
    expect(forged.context).toEqual([]);
    // no glob rule reached the hooks: a work run's only Bash-matched pre-call hooks are the idle
    // guard and the proof setup marker, and its only post-call hooks are the proof setup ones
    expect(forged.hooks?.PreToolUse?.map((entry) => entry.matcher)).toEqual(['Bash', 'Bash']);
    expect(forged.hooks?.PreToolUse?.[0]).toEqual(bashIdleHooks().PreToolUse?.[0]);
    expect(forged.hooks?.PostToolUse?.map((entry) => entry.matcher)).toEqual([
      'Bash',
      'ToolSearch',
    ]);
    // the same ids are injected for their owner, so the empty list above is the filter's doing
    const ownAgent = { ...agent.json, userId: a.user, ruleIds, runbookIds };
    const own = await buildRunOptions(ownAgent, h.workspaceRoot, 't', {
      sessionId: crypto.randomUUID(),
      hubTools: null,
      lineContext: [],
      mode: 'work',
      rows: unwrapNote(await loadContextRows(ownAgent, a.projectId)),
    });
    expect(own.context.map((part) => part.source)).toEqual(['runbookIndex', 'alwaysRules']);
    expect(own.context.find((part) => part.source === 'alwaysRules')?.text).toContain(
      'secretproject',
    );
    expect(await touch(own.hooks, sessionId, `${h.workspaceRoot}/x.ts`)).toContain('secretglob');

    const reader = (userId: number) => ({ userId, ruleIds, roleIds: [], excludedRuleIds: [] });
    expect(await loadRelevanceRules(reader(b.user), a.projectId)).toEqual([]);
    expect((await loadRelevanceRules(reader(a.user), null)).map((r) => r.content)).toEqual([
      'secretrelevance',
    ]);
  });

  // High tier (authorization). Bug caught: REST reading or listing another user's session, its
  // children, tree or runs, or answering in a way that tells a probe the id exists.
  test("B cannot read or list A's session over REST", async () => {
    const theirs = await h.api(b.user, 'GET', `/api/v1/sessions/${sessionId}`);
    const missing = await h.api(b.user, 'GET', `/api/v1/sessions/${crypto.randomUUID()}`);
    expect(theirs.status).toBe(404);
    expect(theirs.json).toEqual(missing.json);
    const list = await h.api(b.user, 'GET', '/api/v1/sessions?limit=200');
    expect(list.status).toBe(200);
    expect(list.json).toEqual([]);
    expect((await h.api(b.user, 'GET', '/api/v1/sessions?topLevel=true')).json).toEqual([]);
    for (const part of ['children', 'tree', 'runs']) {
      const path = `/api/v1/sessions/${sessionId}/${part}`;
      expect((await h.api(b.user, 'GET', path)).status).toBe(404);
      expect((await h.api(a.user, 'GET', path)).status).toBe(200);
    }
    expect((await h.api(a.user, 'GET', `/api/v1/sessions/${sessionId}`)).status).toBe(200);
  });
});

describe('the launch checks', () => {
  // High tier (authorization). Bug caught: an agent run in a project it was never given, or kept
  // running in one after it was taken away or after the agent was deleted, through a resume that
  // skips the launch check. Each refusal must start no turn.
  test.each([
    ['a project not attached to the agent', 'unattached'],
    ['a resume after the project was detached', 'detached'],
    ['a resume after the agent was deleted', 'deleted'],
  ] as const)('refuses %s', async (_case, kind) => {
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
  });
});

describe('giving a session whose agent was deleted a new agent', () => {
  const patch = (user: number, sessionId: string, body: object) =>
    h.api(user, 'PATCH', `/api/v1/sessions/${sessionId}`, body);

  // High tier (authorization and data integrity). Bug caught: a session that still has its agent
  // handed to another agent, a handed-over session rebound, another user's agent given to the
  // session, or an agent that cannot launch in the session's project bound to it, so the message
  // after the rebind is refused. The refusals change nothing.
  test('refuses a rebind unless the agent is gone and the session is not handed over', async () => {
    const u = await setUpUser();
    const stranger = await setUpUser();
    const socket = await opened(h.connect(u.user));
    try {
      const sessionId = await startSession(socket, u.agentId, u.projectId);
      const spare = await h.api(
        u.user,
        'POST',
        '/api/v1/agents',
        agentBody('Spare', [u.projectId]),
      );
      const spareId = spare.json.id as number;
      const attempt = { agentId: spareId, retired: false };

      expect((await patch(u.user, sessionId, attempt)).status).toBe(409);

      const successorId = await startSession(socket, u.agentId, u.projectId);
      await h.api(u.user, 'DELETE', `/api/v1/agents/${u.agentId}`);
      const unattached = await h.api(u.user, 'POST', '/api/v1/agents', agentBody('Elsewhere', []));
      const refusals: Array<[number, string, object]> = [
        [404, 'an agent of another user', { agentId: stranger.agentId, retired: false }],
        [
          404,
          'an agent not attached to the project',
          { agentId: unattached.json.id, retired: false },
        ],
        [404, 'an agent that does not exist', { agentId: 999_999_999, retired: false }],
        [400, 'an agentId without retired: false', { agentId: spareId }],
        [400, 'an agentId with retired: true', { agentId: spareId, retired: true }],
      ];
      for (const [status, caption, body] of refusals) {
        expect([caption, (await patch(u.user, sessionId, body)).status]).toEqual([caption, status]);
      }
      expect((await patch(stranger.user, sessionId, attempt)).status).toBe(404);

      await Session.update({ replacedBySessionId: successorId }, { where: { id: sessionId } });
      expect((await patch(u.user, sessionId, attempt)).status).toBe(409);
      expect((await Session.findByPk(sessionId))?.agentId).toBeNull();
    } finally {
      await socket.close();
    }
  });

  // Medium tier (the endpoint, then the next message). Bug caught: the rebind saved without
  // bringing the session back or returning the full row, or a message after it still refused, or
  // the continued run started over, or run as the deleted agent instead of the new one.
  test('binds the new agent, and the next message continues the conversation as that agent', async () => {
    const u = await setUpUser();
    const socket = await opened(h.connect(u.user));
    try {
      const sessionId = await startSession(socket, u.agentId, u.projectId);
      const spare = await h.api(u.user, 'POST', '/api/v1/agents', {
        ...agentBody('Spare', [u.projectId]),
        definition: 'You are the replacement.',
        tools: ['Read', 'Grep'],
      });
      const spareId = spare.json.id as number;
      await h.api(u.user, 'DELETE', `/api/v1/agents/${u.agentId}`);
      await patch(u.user, sessionId, { retired: true });

      const rebound = await patch(u.user, sessionId, { agentId: spareId, retired: false });
      expect(rebound.status).toBe(200);
      expect([rebound.json.agentId, rebound.json.retired, rebound.json.projectId]).toEqual([
        spareId,
        false,
        u.projectId,
      ]);
      v.parse(SessionViewSchema, rebound.json);

      const callsBefore = calls.length;
      socket.send({ type: 'send', sessionId, text: 'carry on' });
      await socket.next(
        (m) => m.type === 'turnEnd' && m.sessionId === sessionId && calls.length > callsBefore,
      );
      const resumed = calls.slice(callsBefore).find((call) => call.session.id === sessionId);
      expect(resumed?.session).toEqual({ userId: u.user, id: sessionId, resume: true });
      expect(resumed?.options.systemPrompt).toBe('You are the replacement.');
      expect(resumed?.options.tools).toContain('Grep');
      expect((await patch(u.user, sessionId, { agentId: u.agentId, retired: false })).status).toBe(
        409,
      );
    } finally {
      await socket.close();
    }
  });
});

describe("the hub's Max turns", () => {
  // High tier (the cap bounds how long a run goes on). Bug caught: a stored Max turns that never
  // reaches the turn's options (every run takes 50), a value read once and kept across a resume, a
  // cleared value not returning to the default of 50, or an agent save still taking a cap of its own.
  test('every turn runs with the stored value, 50 when none is stored', async () => {
    const u = await setUpUser();
    const setMaxTurns = async (maxTurns: number | null) =>
      h.api(u.user, 'PATCH', '/api/v1/settings', { maxTurns });
    const nextTurnEnd = async (socket: SocketClient, index: number) =>
      socket.next(
        (m) =>
          m.type === 'turnEnd' &&
          socket.received.filter((x) => x.type === 'turnEnd').indexOf(m) === index,
      );

    expect((await setMaxTurns(200)).status).toBe(200);
    const socket = await opened(h.connect(u.user));
    const sessionId = await startSession(socket, u.agentId, u.projectId);
    expect((await setMaxTurns(7)).status).toBe(200);
    socket.send({ type: 'send', sessionId, text: 'again' });
    await nextTurnEnd(socket, 1);
    expect((await setMaxTurns(null)).json.maxTurns).toMatchObject({ value: 50, stored: null });
    socket.send({ type: 'send', sessionId, text: 'and once more' });
    await nextTurnEnd(socket, 2);
    expect(calls.filter((c) => c.session.id === sessionId).map((c) => c.options.maxTurns)).toEqual([
      200, 7, 50,
    ]);
    await socket.close();

    // the agent has no cap of its own: its body and its stored row carry none
    const saved = await h.api(u.user, 'PUT', `/api/v1/agents/${u.agentId}`, {
      ...agentBody('Helper', [u.projectId]),
      maxTurns: 7,
    });
    expect(saved.json).not.toHaveProperty('maxTurns');
  });
});

describe('a conversation over the session socket', () => {
  // Medium tier (the dispatch flow). Bug caught: events lost, reordered or missing their session
  // id on the way from the runner to the client, a session row written without its owner, agent,
  // project or title, a second message that starts a fresh conversation, or runs another agent, in
  // another folder or under another title, instead of resuming, or a turn run with no title, which
  // makes the CLI spend an API call of its own on one every turn; a new session's send answered
  // with no `sent` naming the session it created, or after the session's first event.
  test('streams a turn in order, then resumes the same session in the same agent and project', async () => {
    const u = await setUpUser();
    const socket = await opened(h.connect(u.user));
    const sessionId = await startSession(socket, u.agentId, u.projectId);
    expect(socket.received.filter((m) => m.sessionId === sessionId)).toEqual([
      { type: 'sent', sessionId, id: expect.any(String) },
      ...stubEvents(sessionId).map((event) =>
        event.type === 'turnEnd' ? { ...event, resultUuid: expect.any(String) } : event,
      ),
    ]);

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
    expect([first?.session.userId, second?.session.userId]).toEqual([u.user, u.user]);
    // the hub tools are built fresh for each run, closures and all: their names are what repeats
    expect({
      ...second?.options,
      hubTools: second?.options.hubTools?.names,
      hooks: Object.keys(second?.options.hooks ?? {}),
    }).toEqual({
      ...first?.options,
      hubTools: first?.options.hubTools?.names,
      hooks: Object.keys(first?.options.hooks ?? {}),
    });
    // an agent with no runbooks is sent its definition and no runbooks section
    expect(first?.options).toMatchObject({
      model: 'haiku',
      effort: 'low',
      tools: ['Read', ...alwaysOnHubTools],
      systemPrompt: 'You are Helper.',
      title: 'hello',
      context: [],
      maxTurns: 50,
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
  });

  // Medium tier (the socket's send contract). Bugs caught: replies that carry no label of their
  // send, so a client pairs them by order and a refused send nothing is awaiting (an interrupt with
  // no text, a frame that fails the schema) takes the place of an older send; a label echoed on a
  // frame that carried none or an invalid one.
  test('echoes the clientId of a send on its sent and on its error, and nothing when it has none', async () => {
    const u = await setUpUser();
    const socket = await opened(h.connect(u.user));
    const answerTo = async (label: string): Promise<Record<string, unknown>> =>
      socket.next((m) => (m.type === 'sent' || m.type === 'error') && m.clientId === label);
    const nextTurnEnd = async (index: number) =>
      socket.next(
        (m) =>
          m.type === 'turnEnd' &&
          socket.received.filter((x) => x.type === 'turnEnd').indexOf(m) === index,
      );

    socket.send({
      type: 'send',
      agentId: u.agentId,
      projectId: u.projectId,
      text: 'hello',
      clientId: 'start',
    });
    const started = await answerTo('start');
    expect(started).toMatchObject({ type: 'sent', clientId: 'start' });
    const sessionId = started['sessionId'] as string;
    await nextTurnEnd(0);
    socket.send({ type: 'send', sessionId, text: 'again', clientId: 'second' });
    expect(await answerTo('second')).toMatchObject({ type: 'sent', sessionId, clientId: 'second' });
    await nextTurnEnd(1);

    const unknown = crypto.randomUUID();
    socket.send({ type: 'send', sessionId: unknown, interrupt: true, clientId: 'force' });
    expect(await answerTo('force')).toMatchObject({ type: 'error', message: 'No such session' });
    socket.send({ type: 'send', sessionId, text: 5, clientId: 'broken' });
    expect(await answerTo('broken')).toMatchObject({ type: 'error', message: 'Invalid message' });

    const before = socket.received.length;
    socket.send({ type: 'send', sessionId: unknown, text: 'no label' });
    socket.send({ type: 'send', sessionId: unknown, text: 'too long', clientId: 'x'.repeat(101) });
    await socket.next(
      (m) =>
        m.type === 'error' &&
        socket.received.indexOf(m) >= before &&
        socket.received.slice(before).filter((x) => x.type === 'error').length === 2,
    );
    const errors = socket.received.slice(before).filter((m) => m.type === 'error');
    expect(errors.map((m) => 'clientId' in m)).toEqual([false, false]);
    await socket.close();
  });
});

describe("an agent's live status", () => {
  // Medium tier (the dispatch flow and what a client believes about a row). Bug caught: an agent
  // that never shows live while its session runs, or stays live after the turn ended, a flip not
  // pushed to the owner's open client (the Live chip and the row's dot go stale), or a list that
  // does not say it.
  test('is live while a session has a running turn, idle after, pushed to the owner and listed', async () => {
    const u = await setUpUser();
    const socket = await opened(h.connect(u.user));
    const listedLive = async (): Promise<boolean> =>
      (
        (await h.api(u.user, 'GET', '/api/v1/agents')).json as Array<{
          id: number;
          live: boolean;
        }>
      ).find((row) => row.id === u.agentId)?.live ?? false;
    const isAgentPush =
      (live: boolean) =>
      (m: { type: string; kind?: string; row?: { id: number; live: boolean } }) =>
        m.type === 'rowUpdated' &&
        m.kind === 'agent' &&
        m.row?.id === u.agentId &&
        m.row.live === live;
    expect(await listedLive()).toBe(false);

    const before = calls.length;
    socket.send({
      type: 'send',
      agentId: u.agentId,
      projectId: u.projectId,
      text: `${HOLD} live`,
    });
    let turn: HeldTurn | undefined = undefined;
    const deadline = Date.now() + 5000;
    while (turn === undefined && Date.now() < deadline) {
      const started = calls.slice(before).find((c) => held.has(c.session.id));
      turn = started === undefined ? undefined : held.get(started.session.id);
      await Bun.sleep(10);
    }
    if (turn === undefined) throw new Error('the turn never started');

    const went = await socket.next(isAgentPush(true));
    expect(went.row.promptTokens).toBeGreaterThan(0);
    expect(await listedLive()).toBe(true);

    turn.release();
    await socket.next(isAgentPush(false));
    expect(await listedLive()).toBe(false);
    await socket.close();
  });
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
  // cannot see by design, a GLOB or RELEVANCE rule leaking into the prompt, a rules section sent
  // for an agent that has no ALWAYS rule, or a part sent outside its tag (the definition outside
  // agent-definition, the rules in the `rules` tag a relevance rule is appended in).
  test('sends the definition, the runbook names by name, then the ALWAYS rules in full by name, nothing else', async () => {
    const u = await setUpRunbooks();
    const { options, text } = await promptOf(u);
    expect(options.systemPrompt).toBe('You are Helper.');
    const order = [
      '<agent-definition>\nYou are Helper.\n</agent-definition>',
      '<runbooks>\nThese are the runbooks you have',
      'Alpha backups',
      'How Alpha backups are done',
      'Zulu deploys',
      'How Zulu deploys are done',
      '<always-rules>\nThese rules always apply',
      'Alpha tone',
      'Keep a calm tone.\n\nNever use alphaword.',
      'Zeta replies',
      'Begin every reply with zetaword.',
    ].map((needle) => text.indexOf(needle));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(text).not.toContain('<rules>');
    expect(text).not.toContain('## Runbooks');
    for (const absent of ['bodyonly', 'Glob rule', 'globword', 'Relevance rule', 'relevantword']) {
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
    expect(without.text).not.toContain('<always-rules>');
    expect(without.text).not.toContain('zetaword');
    expect(without.text).not.toContain('alphaword');
  });

  // Medium tier (the dispatch flow). Bug caught: a project's ALWAYS rule missing from the prompt of
  // a session started in that project, or sent to the same agent's session in another project.
  test("a project's ALWAYS rule is in its project's sessions and in no other project's", async () => {
    const u = await setUpUser();
    const other = await h.api(u.user, 'POST', '/api/v1/projects', { name: 'Elsewhere' });
    expect(other.status).toBe(201);
    const both = await h.api(
      u.user,
      'PUT',
      `/api/v1/agents/${u.agentId}`,
      agentBody('Helper', [u.projectId, other.json.id as number]),
    );
    expect(both.status).toBe(200);
    const rule = await h.api(u.user, 'POST', '/api/v1/rules', {
      name: 'Work only',
      description: 'd',
      content: 'Say workonlyword.',
      trigger: { by: 'ALWAYS' },
      projectId: u.projectId,
    });
    expect(rule.status).toBe(201);
    const here = await promptOf(u);
    const there = await promptOf({ ...u, projectId: other.json.id as number });
    expect(here.text).toContain('### Work only\n\nSay workonlyword.');
    expect(there.text).not.toContain('workonlyword');
  });

  // High tier (data integrity between what is stored and what is sent). Bug caught: the count
  // worker measures a runbook's header or an ALWAYS rule as one text and the turn is sent another,
  // so the stored headerTokens or contentTokens silently stops describing what the model receives,
  // or a renamed rule keeps the count of its old name.
  test("stores as a runbook's headerTokens and a rule's contentTokens the count of the exact text sent", async () => {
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
    expect(
      rulesPart?.text.endsWith(
        `${always.map((id) => contents.get(id)).join('\n\n')}\n</always-rules>`,
      ),
    ).toBe(true);
    for (const id of always) {
      const stored = await h.api(u.user, 'GET', `/api/v1/rules/${id}`);
      expect(stored.json.contentTokens).toBe(fakeCount(contents.get(id) ?? ''));
    }

    // a rename changes the text sent, so the stored count is dropped and measured on the new one
    const renamed = await h.api(u.user, 'PUT', `/api/v1/rules/${zeta}`, {
      ...ruleBodies[0],
      roleIds: [],
      name: 'Zeta replies renamed',
      description: 'About Zeta replies',
    });
    expect(renamed.json.contentTokens).toBeNull();
    const remeasured = await measure('rules', zeta ?? 0, 1);
    expect((await promptOf(u)).text).toContain(remeasured);
    const stored = await h.api(u.user, 'GET', `/api/v1/rules/${zeta}`);
    expect(stored.json.contentTokens).toBe(fakeCount(remeasured));
  });

  // Medium tier (the agent GET). Bug caught: the breakdown drifting from what a turn is sent: a
  // part the turn sends missing from it or out of order, an ALWAYS rule counted at less than its
  // full content, a runbook counted with its body, a GLOB or RELEVANCE rule counted up front, or a
  // total that is not the sum of its items.
  test("the agent's GET lists what a turn sends in order, with a total that is the sum of the items", async () => {
    const u = await setUpRunbooks();
    // this test's rows only: measureMissing would measure every row the earlier tests left
    const { measureAgent, measureRow } = await import('../modules/library/tokenCounts');
    await measureRow('runbooks', u.runbookIds[0] ?? 0);
    await measureRow('runbooks', u.runbookIds[1] ?? 0);
    for (const id of u.ruleIds) await measureRow('rules', id);
    await measureAgent(u.agentId);
    const { options } = await promptOf(u);
    const get = async (): Promise<ContextBreakdown> =>
      (await h.api(u.user, 'GET', `/api/v1/agents/${u.agentId}`)).json.contextBreakdown;

    const b = await get();
    expect(b.items.map((item) => item.kind)).toEqual([
      'tools',
      'hubTools',
      'cli',
      // the hub's blocks: mid-turn messages, writing for the owner, verification, the tool map
      'hub',
      'hub',
      'hub',
      'hub',
      'agent',
      'runbooks',
      'rules',
      'environment',
    ]);
    expect(b.complete).toBe(true);
    const counts = b.items.map((item) =>
      item.deferred === true ? 0 : (item.tokens ?? Number.NaN),
    );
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
    expect(b.items.find((item) => item.kind === 'runbooks')?.entries?.map((e) => e.tokens)).toEqual(
      ['Alpha backups', 'Zulu deploys'].map((name) =>
        fakeCount(renderHeader({ name, description: `How ${name} are done` })),
      ),
    );

    // the GLOB and RELEVANCE rules are on demand, and add nothing to the total up front
    expect(b.onDemand.rules.map(({ name, trigger, globs }) => ({ name, trigger, globs }))).toEqual([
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
  });

  // Medium tier (the agent GET). Bug caught: a count not measured yet reported as 0, so an agent
  // whose rule has not been measured looks smaller than it is and nothing says the total is short.
  test('a count not measured yet is reported pending and the total says it is incomplete', async () => {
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
    const known = pending.items.reduce(
      (sum, item) => sum + (item.deferred === true ? 0 : (item.tokens ?? 0)),
      0,
    );
    expect(pending.upFrontTokens).toBe(known);

    const { measureAgent, measureRow } = await import('../modules/library/tokenCounts');
    await measureRow('rules', rule.json.id);
    await measureAgent(u.agentId);
    const measured = await get();
    expect(measured.complete).toBe(true);
    expect(measured.items.find((item) => item.kind === 'rules')?.tokens).toBeGreaterThan(0);
  });

  // Sends a message into the session and waits for the turn it starts to end.
  const say = async (socket: SocketClient, sessionId: string, text: string): Promise<void> => {
    const before = socket.received.length;
    socket.send({ type: 'send', sessionId, text });
    await socket.next((m) => m.type === 'turnEnd' && socket.received.indexOf(m) >= before);
  };

  // What the agent received of each message of the session, in order.
  const receivedBy = (sessionId: string): Array<string> =>
    calls.filter((call) => call.session.id === sessionId).map((call) => newestText(call.prompt));

  // Medium tier (what a running session is told of its library). Bug caught: an edit made after a
  // session started never reaching it (the CLI replays the prompt it started with), reaching it on
  // a later message too, missing the item that was detached, or carrying a rule that is not part
  // of the prompt (GLOB and RELEVANCE rules arrive when triggered).
  test('an edit to the library reaches a running session on its next message, once', async () => {
    const u = await setUpRunbooks();
    const [, alpha, glob, relevance] = u.ruleIds;
    const [zulu] = u.runbookIds;
    const socket = await opened(h.connect(u.user));
    try {
      const sessionId = await startSession(socket, u.agentId, u.projectId);
      const saved = async (path: string, body: Record<string, unknown>): Promise<void> => {
        expect((await h.api(u.user, 'PUT', path, body)).status).toBe(200);
      };
      const late = await h.api(u.user, 'POST', '/api/v1/rules', {
        name: 'Late',
        description: 'Added after the start',
        content: 'Answer in haiku.',
        trigger: { by: 'ALWAYS' },
      });
      await saved(`/api/v1/rules/${alpha}`, {
        ...ruleBodies[1],
        description: 'About Alpha tone',
        content: 'A calmer tone.',
        roleIds: [],
      });
      await saved(`/api/v1/runbooks/${zulu}`, {
        name: 'Zulu deploys',
        description: 'A new line',
        content: 'A body nobody is sent',
        roleIds: [],
      });
      await saved(`/api/v1/agents/${u.agentId}`, {
        ...agentBody('Helper', [u.projectId]),
        definition: 'You are Helper, edited.',
        runbookIds: u.runbookIds,
        // Zeta detached, Late attached; the GLOB and RELEVANCE rules stay
        ruleIds: [alpha, glob, relevance, late.json.id],
      });

      await say(socket, sessionId, 'second');
      await say(socket, sessionId, 'third');
      const [first, second, third] = receivedBy(sessionId);
      expect(first).toBe('hello');
      expect(second?.startsWith('second\n\n<library-update>\n')).toBe(true);
      expect(second?.endsWith('\n</library-update>')).toBe(true);
      for (const sent of [
        'You are Helper, edited.',
        '### Alpha tone\n\nA calmer tone.',
        '- **Zulu deploys**: A new line',
        'New rule "Late":\n### Late\n\nAnswer in haiku.',
        'No longer apply, ignore them: rule "Zeta replies".',
      ]) {
        expect(second).toContain(sent);
      }
      // a rule that is not part of the prompt, and an item that did not change, are not sent again
      expect(second).not.toContain('globword');
      expect(second).not.toContain('Alpha backups');
      expect(third).toBe('third');
    } finally {
      await socket.close();
    }
  });

  // Medium tier (what a running session is served and told of its org chart). Bug caught: the hub
  // tools a session is served, or the text it is told about its lines, staying what they were when
  // it started, or the two disagreeing (a tool with no text about it).
  test('a line drawn after a session started grants its hub tools and is told in the next message', async () => {
    const u = await setUpUser();
    const socket = await opened(h.connect(u.user));
    try {
      const sessionId = await startSession(socket, u.agentId, u.projectId);
      const target = await h.newAgent(u.user, { name: 'Worker', projectIds: [u.projectId] });
      const from = await h.newSeat(u.user, u.agentId);
      await h.newLine(u.user, from, await h.newSeat(u.user, target), 'delegate');

      await say(socket, sessionId, 'second');
      const second = calls.filter((call) => call.session.id === sessionId).at(-1);
      expect(second?.options.tools).toContain('mcp__hub__dispatch_agent');
      expect(receivedBy(sessionId).at(-1)).toContain(`Worker (agentId ${target})`);
      const { default: Session } = await import('../database/models/Session');
      expect((await Session.findByPk(sessionId))?.grantedHubTools).toContain(
        'mcp__hub__dispatch_agent',
      );
    } finally {
      await socket.close();
    }
  });

  // High tier (data integrity of what the agent is told). Bug caught: two messages racing for one
  // change both carrying it (or neither), a session from before migration 58 given a note for edits
  // it cannot be shown, or a note that never reached the agent staying claimed.
  test('one of two racing messages claims a change, a session with no record gets one with no note, and a release gives it back', async () => {
    const u = await setUpUser();
    const socket = await opened(h.connect(u.user));
    let sessionId: string;
    try {
      sessionId = await startSession(socket, u.agentId, u.projectId);
    } finally {
      await socket.close();
    }
    const { claimLibrary } = await import('../modules/sessions/libraryDelivery');
    const { default: Session } = await import('../database/models/Session');
    const items = (definition: string) =>
      libraryItems({ definition, rules: [], runbooks: [], lineContext: [], notes: [] });
    const told = toDelivered(items('You are Helper.'));
    const now = items('You are Helper, edited.');
    const stored = async () => (await Session.findByPk(sessionId))?.deliveredLibrary;

    await Session.update({ deliveredLibrary: told }, { where: { id: sessionId } });
    const racing = await Promise.all([
      claimLibrary(sessionId, told, now),
      claimLibrary(sessionId, told, now),
    ]);
    expect(racing.filter((claim) => claim !== null)).toHaveLength(1);
    expect(await stored()).toEqual(toDelivered(now));

    // handing the message over failed: the record goes back, and the next message carries it
    await racing.find((claim) => claim !== null)?.release();
    expect(await stored()).toEqual(told);
    const again = await claimLibrary(sessionId, told, now);
    expect(again?.note).toContain('You are Helper, edited.');

    // a session with no record: stored as it stands, no note
    await Session.update({ deliveredLibrary: null }, { where: { id: sessionId } });
    const legacy = await claimLibrary(sessionId, null, now);
    expect(legacy?.note).toBeNull();
    expect(await stored()).toEqual(toDelivered(now));
  });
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
  });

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
  ] as const)('touching %s', async (_case, filePath, sent) => {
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
  });

  // High tier (data integrity). Bug caught: a rule sent again on a later match in the same session,
  // or again after a resume (a new process, so a new hook with nothing in memory), or never sent
  // in a second session because the record is not per session.
  test('sends a rule once per session, a resumed one included, and again in another session', async () => {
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
  });

  // High tier (data integrity). Bug caught: several rules matched by one touch sent out of name
  // order (or in a locale's order), in a format other than the one an ALWAYS rule is sent and
  // measured in, or a rule of another trigger sent by the hook.
  test('sends every matching rule in name order, joined by a blank line, and only GLOB rules', async () => {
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
  });

  // High tier (data integrity). Bug caught: a record that fails either breaking the turn (the hook
  // throws) or sending the rule unrecorded, so it is sent again at the next match.
  test('sends nothing when the record fails, and the rule at the next match that records it', async () => {
    const rules = await saveRules([
      { name: 'TS failing', content: 'failword', trigger: { by: 'GLOB', globs: ['**/*.ts'] } },
    ]);
    const session = await newSession();
    const failing = await hooksFor(rules, async () => {
      throw new Error('the database is gone');
    });
    expect(await touch(failing, session, `${cwd}/a.ts`)).toBeNull();
    expect(await touch(await hooksFor(rules), session, `${cwd}/a.ts`)).toContain('failword');
  });
});

describe('relevance-triggered rules', () => {
  const loginBody = {
    name: 'Login security',
    description: 'Applies when writing code that handles logins, passwords or sessions',
    content: 'Hash passwords with argon2id. Mark: relevanceloginword.',
    trigger: { by: 'RELEVANCE' },
  };
  const dependencyBody = {
    name: 'Dependency policy',
    description: 'Applies when adding, upgrading or removing a third-party package',
    content: 'Pin exact versions. Mark: relevancedependencyword.',
    trigger: { by: 'RELEVANCE' },
  };
  const USAGE = {
    inputTokens: 40,
    cacheWriteTokens: 300,
    cacheReadTokens: 1500,
    outputTokens: 9,
    estimatedUsd: 0.0012,
  };

  // A user and an agent using the two RELEVANCE rules and one ALWAYS rule.
  const setUpAgent = async (): Promise<{
    user: number;
    projectId: number;
    agentId: number;
    login: number;
    dependency: number;
  }> => {
    const u = await setUpUser();
    const ids: Array<number> = [];
    for (const body of [
      loginBody,
      dependencyBody,
      { name: 'Always', description: 'd', content: 'c', trigger: { by: 'ALWAYS' } },
    ]) {
      const saved = await h.api(u.user, 'POST', '/api/v1/rules', body);
      expect(saved.status).toBe(201);
      ids.push(saved.json.id as number);
    }
    const agent = await h.api(u.user, 'PUT', `/api/v1/agents/${u.agentId}`, {
      ...agentBody('Helper', [u.projectId]),
      ruleIds: ids,
    });
    expect(agent.status).toBe(200);
    const [login = 0, dependency = 0] = ids;
    return { ...u, login, dependency };
  };

  // Answers with these ids and USAGE.
  const picking =
    (...ruleIds: Array<number>): PickWith =>
    async () => ({ ruleIds, model: 'claude-haiku-test', usage: USAGE });

  // oxlint-disable-next-line typescript/no-explicit-any -- rows come back as whatever the SQL selects
  const usageRows = async (sessionId: string): Promise<Array<any>> => {
    const { sequelize } = await import('../database/models');
    const [rows] = await sequelize.query(
      `SELECT * FROM "modelCalls" WHERE "sessionId" = '${sessionId}' ORDER BY "id"`,
    );
    return rows;
  };

  // Waits until `check` holds: the usage row is written after the message is handed over, which
  // the client sees no event for.
  const eventually = async (check: () => Promise<boolean>): Promise<void> => {
    const deadline = Date.now() + 5000;
    while (!(await check())) {
      if (Date.now() > deadline) throw new Error('condition never held');
      await Bun.sleep(10);
    }
  };

  const rowCount = async (sessionId: string, n: number): Promise<void> =>
    eventually(async () => (await usageRows(sessionId)).length === n);

  const runsOf = (sessionId: string): Array<RunnerCall> =>
    calls.filter((call) => call.session.id === sessionId);

  // Sends and waits for the turn the message starts to end; returns the session's id.
  const sendTurn = async (client: SocketClient, message: object): Promise<string> => {
    const before = client.received.length;
    client.send({ type: 'send', ...message });
    const end = await client.next(
      (m) => m.type === 'turnEnd' && client.received.indexOf(m) >= before,
    );
    return end.sessionId as string;
  };

  // A session whose first turn stays running (HOLD) and the turn's record.
  const heldSession = async (
    client: SocketClient,
    u: { agentId: number; projectId: number },
    text = `${HOLD} on`,
  ): Promise<{ sessionId: string; turn: HeldTurn }> => {
    const before = calls.length;
    client.send({ type: 'send', agentId: u.agentId, projectId: u.projectId, text });
    const started = (): RunnerCall | undefined =>
      calls.slice(before).find((c) => c.prompt === text && held.has(c.session.id));
    await eventually(async () => started() !== undefined);
    const sessionId = started()?.session.id ?? '';
    const turn = held.get(sessionId);
    if (turn === undefined) throw new Error('no held turn');
    // so a test that counts messages from here on does not meet this one's ack
    await client.next((m) => m.type === 'sent' && m.sessionId === sessionId);
    return { sessionId, turn };
  };

  afterEach(() => {
    pickWith = pickNothing;
    pickNoteIds = [];
  });

  // Medium tier. Bug caught (card #931): a rule or note picked for a mid-turn message that a plain
  // cancel dropped before the model read it, still counted as sent, so no later message of the
  // session ever sends it.
  test('sends again the rule and note a cancelled turn dropped with their message', async () => {
    const u = await setUpAgent();
    const note = await h.api(u.user, 'POST', '/api/v1/notes', {
      agentId: u.agentId,
      title: 'Cancelled note',
      readWhen: 'Read when building the login endpoint',
      body: 'cancellednoteword',
      trigger: 'RELEVANCE',
    });
    expect(note.status).toBe(201);
    const socket = await opened(h.connect(u.user));
    try {
      const { sessionId, turn } = await heldSession(socket, u);
      pickWith = picking(u.login);
      pickNoteIds = [note.json.id as number];
      socket.send({ type: 'send', sessionId, text: 'build the login endpoint' });
      await eventually(async () => turn.sent.length === 1);
      expect(turn.sent[0]).toContain('relevanceloginword');
      expect(turn.sent[0]).toContain('cancellednoteword');

      const before = socket.received.length;
      socket.send({ type: 'cancel', sessionId });
      await socket.next(
        (m) =>
          m.type === 'turnEnd' && m.sessionId === sessionId && socket.received.indexOf(m) >= before,
      );
      const { sequelize } = await import('../database/models');
      await eventually(async () => {
        const [recorded] = await sequelize.query(
          `SELECT (SELECT count(*) FROM "sessionRuleInjections" WHERE "sessionId" = '${sessionId}')
                + (SELECT count(*) FROM "sessionNoteInjections" WHERE "sessionId" = '${sessionId}') AS n`,
        );
        return Number((recorded[0] as { n: string }).n) === 0;
      });

      await sendTurn(socket, { sessionId, text: 'build the login endpoint again' });
      const prompt = runsOf(sessionId).at(-1)?.prompt;
      expect(prompt).toContain('relevanceloginword');
      expect(prompt).toContain('cancellednoteword');
    } finally {
      await socket.close();
    }
  });

  test('Medium: a rule and note dropped with a failed turn are sent again by the next message', async () => {
    const u = await setUpAgent();
    const note = await h.api(u.user, 'POST', '/api/v1/notes', {
      agentId: u.agentId,
      title: 'Failed note',
      readWhen: 'Read when building the login endpoint',
      body: 'failednoteword',
      trigger: 'RELEVANCE',
    });
    expect(note.status).toBe(201);
    const socket = await opened(h.connect(u.user));
    try {
      const { sessionId, turn } = await heldSession(
        socket,
        u,
        `${HOLD} on, ${FAILS_WHEN_RELEASED}`,
      );
      pickWith = picking(u.login);
      pickNoteIds = [note.json.id as number];
      socket.send({ type: 'send', sessionId, text: 'build the login endpoint' });
      await eventually(async () => turn.sent.length === 1);
      expect(turn.sent[0]).toContain('relevanceloginword');
      expect(turn.sent[0]).toContain('failednoteword');

      turn.release();
      const { sequelize } = await import('../database/models');
      await eventually(async () => {
        const [recorded] = await sequelize.query(
          `SELECT (SELECT count(*) FROM "sessionRuleInjections" WHERE "sessionId" = '${sessionId}')
                + (SELECT count(*) FROM "sessionNoteInjections" WHERE "sessionId" = '${sessionId}') AS n`,
        );
        return Number((recorded[0] as { n: string }).n) === 0;
      });

      await sendTurn(socket, { sessionId, text: 'build the login endpoint again' });
      const prompt = runsOf(sessionId).at(-1)?.prompt;
      expect(prompt).toContain('relevanceloginword');
      expect(prompt).toContain('failednoteword');
    } finally {
      await socket.close();
    }
  });

  // Medium tier (the dispatch flow). Bug caught: a picked rule that never reaches the agent, reaches
  // it again on a later message of the session, lands in the system prompt or in the user's own
  // text (the session's title), a picker shown another trigger's rules or anything but the user's
  // words, a usage row missing or recording the wrong picks, or the rulesInjected event missing
  // or arriving after the turn's own events.
  test('sends a picked rule with the message once per session and records every pick', async () => {
    const u = await setUpAgent();
    const socket = await opened(h.connect(u.user));
    try {
      pickWith = picking(u.login);
      const text = 'build the login endpoint';
      const sessionId = await sendTurn(socket, {
        agentId: u.agentId,
        projectId: u.projectId,
        text,
      });
      const [first] = runsOf(sessionId);
      expect(first?.prompt).toBe(withRules(text, [loginBody]));
      expect(first?.prompt).toContain('relevanceloginword');
      const system = composeSystemPrompt(
        first?.options.systemPrompt ?? '',
        first?.options.context ?? [],
      );
      expect(system.text).not.toContain('relevanceloginword');
      expect(picks.at(-1)?.message).toBe(text);
      expect(picks.at(-1)?.ruleIds.toSorted((x, y) => x - y)).toEqual([u.login, u.dependency]);
      // after the `sent` of the message, before the turn's own events
      expect(socket.received.filter((m) => m.sessionId === sessionId)[1]).toEqual({
        type: 'rulesInjected',
        sessionId,
        rules: [{ id: u.login, name: loginBody.name }],
        delivery: 'newTurn',
      });
      const session = await h.api(u.user, 'GET', `/api/v1/sessions/${sessionId}`);
      expect(session.json.title).toBe(text);
      await rowCount(sessionId, 1);
      expect((await usageRows(sessionId))[0]).toMatchObject({
        purpose: 'relevance',
        userId: u.user,
        agentId: u.agentId,
        model: 'claude-haiku-test',
        outcome: 'ok',
        timeoutMs: PICK_TIMEOUT_MS,
        inputTokens: 40,
        cacheWriteTokens: 300,
        cacheReadTokens: 1500,
        outputTokens: 9,
        estimatedUsd: '0.001200',
        ruleCount: 2,
        pickedRuleIds: [u.login],
        injectedRuleIds: [u.login],
      });

      // picked again: the pick runs and is recorded, the rule is not sent again
      const again = 'now add a password reset to the login';
      await sendTurn(socket, { sessionId, text: again });
      expect(runsOf(sessionId)[1]?.prompt).toBe(again);
      expect(picks.at(-1)?.message).toBe(again);
      await rowCount(sessionId, 2);
      expect((await usageRows(sessionId))[1]).toMatchObject({
        outcome: 'ok',
        pickedRuleIds: [u.login],
        injectedRuleIds: [],
      });
      expect(socket.received.filter((m) => m.type === 'rulesInjected')).toHaveLength(1);
    } finally {
      await socket.close();
    }
  });

  // Medium tier. Bug caught: the picker called (spending a model call and writing a row) for a
  // message whose sender marked it as the same task, or with the kill switch set.
  test.each(['skipRelevance', 'RELEVANCE_PICKER=off'] as const)(
    'runs no picker and records nothing with %s',
    async (how) => {
      const u = await setUpAgent();
      const socket = await opened(h.connect(u.user));
      try {
        pickWith = picking(u.login);
        if (how === 'RELEVANCE_PICKER=off') Bun.env['RELEVANCE_PICKER'] = 'Off';
        const before = picks.length;
        const sessionId = await sendTurn(socket, {
          agentId: u.agentId,
          projectId: u.projectId,
          text: 'build the login endpoint',
          ...(how === 'skipRelevance' ? { skipRelevance: true } : {}),
        });
        expect(picks.length).toBe(before);
        expect(runsOf(sessionId)[0]?.prompt).toBe('build the login endpoint');
        expect(await usageRows(sessionId)).toEqual([]);
      } finally {
        delete Bun.env['RELEVANCE_PICKER'];
        await socket.close();
      }
    },
  );

  // Medium tier. Bug caught: a picker that hangs holding the user's message past its cap, or one
  // that fails breaking the dispatch, instead of the message going out as written, or either
  // leaving no usage row (the timeout rate is how the cap is judged).
  test.each(['timeout', 'error'] as const)(
    'sends the message unchanged on a picker %s and records it',
    async (outcome) => {
      const u = await setUpAgent();
      const socket = await opened(h.connect(u.user));
      try {
        pickWith =
          outcome === 'timeout'
            ? async (_message, _rules, signal) =>
                new Promise((_resolve, reject) => {
                  signal.addEventListener('abort', () => {
                    reject(new Error('aborted'));
                  });
                })
            : async () => {
                throw new PickFailure('not JSON', 'claude-haiku-test', USAGE);
              };
        const sessionId = await sendTurn(socket, {
          agentId: u.agentId,
          projectId: u.projectId,
          text: 'build the login endpoint',
        });
        expect(runsOf(sessionId)[0]?.prompt).toBe('build the login endpoint');
        await rowCount(sessionId, 1);
        const [row] = await usageRows(sessionId);
        expect(row).toMatchObject({ outcome, pickedRuleIds: [], injectedRuleIds: [] });
        if (outcome === 'timeout') {
          expect(row.latencyMs).toBeGreaterThanOrEqual(PICK_TIMEOUT_MS - 5);
          expect(row.inputTokens).toBeNull();
        } else {
          expect(row.inputTokens).toBe(40);
        }
      } finally {
        await socket.close();
      }
    },
  );

  // Medium tier. Bug caught: a failed record of the picked rule (here the rule deleted while the
  // pick ran, so the database refuses the row) breaking the dispatch or sending the rule anyway,
  // instead of the bare message going out, with the pick still recorded as having injected nothing.
  test('sends the bare message when recording the picked rule fails', async () => {
    const u = await setUpAgent();
    const socket = await opened(h.connect(u.user));
    const logged = spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      pickWith = async () => {
        expect((await h.api(u.user, 'DELETE', `/api/v1/rules/${u.login}`)).status).toBe(204);
        return { ruleIds: [u.login], model: 'claude-haiku-test', usage: USAGE };
      };
      const text = 'build the login endpoint';
      const sessionId = await sendTurn(socket, {
        agentId: u.agentId,
        projectId: u.projectId,
        text,
      });
      expect(runsOf(sessionId)[0]?.prompt).toBe(text);
      expect(socket.received.filter((m) => m.type === 'rulesInjected')).toEqual([]);
      expect(logged.mock.calls.flat().join(' ')).toContain('Recording relevance rules');
      await rowCount(sessionId, 1);
      expect((await usageRows(sessionId))[0]).toMatchObject({
        outcome: 'ok',
        pickedRuleIds: [u.login],
        injectedRuleIds: [],
      });
    } finally {
      logged.mockRestore();
      await socket.close();
    }
  });

  // Medium tier. Bug caught: a slow pick for one mid-turn message letting the next one overtake it
  // into the running turn, or a mid-turn message's rules not appended or reported as a new turn;
  // and the `sent` replies to two sends on one connection, for different sessions, coming back out
  // of send order (the client pairs each reply with its oldest unanswered send) because the first
  // send's slow pick let the second finish first, or a cancel held behind a send still in its pick.
  test('keeps messages in order when the first pick is slower, and a cancel never waits behind a send', async () => {
    const u = await setUpAgent();
    const socket = await opened(h.connect(u.user));
    try {
      const { sessionId, turn } = await heldSession(socket, u);
      pickWith = async (message) => {
        if (message === 'first') await Bun.sleep(80);
        return { ruleIds: message === 'first' ? [u.login] : [], model: null, usage: null };
      };
      socket.send({ type: 'send', sessionId, text: 'first' });
      socket.send({ type: 'send', sessionId, text: 'second' });
      await eventually(async () => turn.sent.length === 2);
      expect(turn.sent).toEqual([withRules('first', [loginBody]), 'second']);
      expect(socket.received.find((m) => m.type === 'rulesInjected')).toMatchObject({
        sessionId,
        delivery: 'midTurn',
      });
      expect(runsOf(sessionId)).toHaveLength(1);

      // one connection, two sessions: the first send's pick runs to the picker's cap, long after
      // the second send (a new session) could have finished; the cancel of the held turn goes
      // out behind both and must be handled at once
      const earlier = await startSession(socket, u.agentId, u.projectId);
      pickWith = async (message, _rules, signal) =>
        message === 'ordered one'
          ? new Promise((_resolve, reject) => {
              signal.addEventListener('abort', () => {
                reject(new Error('aborted'));
              });
            })
          : { ruleIds: [], model: null, usage: null };
      const before = socket.received.length;
      socket.send({ type: 'send', sessionId: earlier, text: 'ordered one' });
      socket.send({
        type: 'send',
        agentId: u.agentId,
        projectId: u.projectId,
        text: 'ordered two',
      });
      socket.send({ type: 'cancel', sessionId });
      // a pause is not held behind the sends either: it lands while the first is in its pick, so
      // that message is held rather than starting a run (a pause in the send queue would come
      // after it, and the run would start)
      socket.send({ type: 'pause', sessionId: earlier });
      await eventually(async () => turn.cancelled());
      expect(runsOf(earlier)).toHaveLength(1);
      const acked = (): Array<string> =>
        socket.received
          .slice(before)
          .filter((m) => m.type === 'sent')
          .map((m) => m.sessionId as string);
      await eventually(async () => acked().length === 2);
      expect(acked()[0]).toBe(earlier);
      expect(runsOf(earlier)).toHaveLength(1);

      turn.release();
      // the held turn's own first message was picked for too
      await rowCount(sessionId, 3);
    } finally {
      await socket.close();
    }
  });

  // Medium tier. Bug caught: a message whose pick finished after the running turn ended lost
  // (send() answering null into a turn nobody reads) instead of starting a new turn with its rules.
  test('starts a new turn with the message when the turn ended during the pick', async () => {
    const u = await setUpAgent();
    const socket = await opened(h.connect(u.user));
    try {
      const { sessionId, turn } = await heldSession(socket, u);
      pickWith = async () => {
        turn.release();
        await socket.next((m) => m.type === 'turnEnd' && m.sessionId === sessionId);
        return { ruleIds: [u.dependency], model: null, usage: null };
      };
      const before = socket.received.length;
      socket.send({ type: 'send', sessionId, text: 'upgrade lodash' });
      await socket.next(
        (m) =>
          m.type === 'turnEnd' &&
          m.sessionId === sessionId &&
          socket.received
            .slice(before)
            .filter((x) => x.type === 'turnEnd' && x.sessionId === sessionId)
            .indexOf(m) === 1,
      );
      expect(turn.sent).toEqual([]);
      const [, second] = runsOf(sessionId);
      expect(second?.prompt).toBe(withRules('upgrade lodash', [dependencyBody]));
      expect(second?.session.resume).toBe(true);
      expect(socket.received.find((m) => m.type === 'rulesInjected')).toMatchObject({
        delivery: 'newTurn',
      });
    } finally {
      await socket.close();
    }
  });
  // Medium tier. Bug caught: a turn the pick left to start, because the running one ended during it,
  // working in the folder the session had when the message arrived, not the one its own agent
  // moved it to meanwhile (change_project), so the agent's next work lands in the project it left.
  test('a turn started after the pick works in the folder the session was moved to meanwhile', async () => {
    const u = await setUpAgent();
    const socket = await opened(h.connect(u.user));
    try {
      const { default: Project } = await import('../database/models/Project');
      const { default: AgentProject } = await import('../database/models/AgentProject');
      const { default: Session } = await import('../database/models/Session');
      const otherId = await h.newProject(u.user, 'Other');
      await AgentProject.create({ agentId: u.agentId, projectId: otherId, userId: u.user });
      const folderOf = async (id: number): Promise<string> =>
        (await Project.findByPk(id))?.workspacePath ?? '';
      const { sessionId, turn } = await heldSession(socket, u);
      pickWith = async () => {
        // the running turn's agent moves its session, and the turn ends, while the pick runs
        await Session.update(
          { projectId: otherId, noProject: false },
          { where: { id: sessionId } },
        );
        turn.release();
        await socket.next((m) => m.type === 'turnEnd' && m.sessionId === sessionId);
        return { ruleIds: [], model: null, usage: null };
      };
      const before = socket.received.length;
      socket.send({ type: 'send', sessionId, text: 'carry on over there' });
      await socket.next(
        (m) =>
          m.type === 'turnEnd' &&
          m.sessionId === sessionId &&
          socket.received
            .slice(before)
            .filter((x) => x.type === 'turnEnd' && x.sessionId === sessionId)
            .indexOf(m) === 1,
      );
      const [first, second] = runsOf(sessionId);
      expect(first?.options.cwd).toBe(await folderOf(u.projectId));
      expect(second?.options.cwd).toBe(await folderOf(otherId));
    } finally {
      await socket.close();
    }
  });

  describe('a message sent with interrupt', () => {
    // The session events after `before` that belong to the session, by type.
    const typesAfter = (client: SocketClient, sessionId: string, before: number): Array<string> =>
      client.received
        .slice(before)
        .filter((m) => m.sessionId === sessionId)
        .map((m) => m.type as string);

    // Medium tier (the interrupt flow), one row per way the hub treats an interrupt differently.
    // Bug caught: an interrupt that does not cancel the running turn, or starts the new turn as a
    // fresh conversation; the note missing, sent when nothing was stopped (no turn, or a turn that
    // finished on its own as the cancel went out), or put anywhere but first; a message the stopped
    // turn never delivered dropped, reordered, sent after the new one or not reported as carried;
    // the picked rule missing from the new message, or the picker run with skipRelevance; the
    // session's title (the stored user text) taking the note; turnInterrupted missing, sent for a
    // turn that was not stopped, or arriving after the new turn's events; a `sent` that is missing,
    // carries another id than the turn gave the message (send()'s id for the queued one, the
    // turn's opening id for the interrupt's own), or comes after the new turn's events.
    test.each([
      { case: 'stops a running turn', turn: 'running', queued: true, skip: false, noted: true },
      { case: 'with skipRelevance', turn: 'running', queued: false, skip: true, noted: true },
      { case: 'with no turn running', turn: 'none', queued: false, skip: false, noted: false },
      { case: 'racing a turn ending', turn: 'ending', queued: true, skip: false, noted: false },
    ] as const)('$case', async ({ turn: running, queued, skip, noted }) => {
      const u = await setUpAgent();
      const socket = await opened(h.connect(u.user));
      try {
        const first = running === 'ending' ? `${HOLD} on, ${IGNORES_CANCEL}` : `${HOLD} on`;
        const { sessionId, turn } = await heldSession(socket, u, first);
        if (queued) {
          socket.send({ type: 'send', sessionId, text: 'queued first' });
          await eventually(async () => turn.sent.length === 1);
          await socket.next(
            (m) => m.type === 'sent' && m.sessionId === sessionId && m.id === turn.ids[0],
          );
        }
        if (running === 'none') {
          turn.release();
          await socket.next((m) => m.type === 'turnEnd' && m.sessionId === sessionId);
        }
        pickWith = picking(u.login);
        const picksBefore = picks.length;
        const before = socket.received.length;
        const text = 'stop, build the login instead';
        socket.send({ type: 'send', sessionId, text, interrupt: true, skipRelevance: skip });
        if (running === 'ending') {
          await eventually(async () => turn.cancelled());
          turn.release();
        }
        await eventually(async () => runsOf(sessionId).length === 2);
        const next = runsOf(sessionId)[1];
        const sent = skip ? text : withRules(text, [loginBody]);
        const carried = running === 'none' ? [] : turn.sent;
        const blocks = [...(noted ? [INTERRUPT_NOTE_BLOCK] : []), ...carried, sent];
        expect(next?.prompt).toEqual(blocks.length === 1 ? sent : blocks);
        expect(next?.carried).toEqual(running === 'none' ? [] : turn.ids);
        expect(next?.session.resume).toBe(true);
        await socket.next(
          (m) =>
            m.type === 'sent' &&
            m.sessionId === sessionId &&
            m.id === next?.openingId &&
            socket.received.indexOf(m) >= before,
        );
        expect(turn.cancelled()).toBe(running !== 'none');
        expect(picks.length).toBe(picksBefore + (skip ? 0 : 1));
        await socket.next(
          (m) =>
            m.type === 'turnEnd' &&
            m.sessionId === sessionId &&
            socket.received.indexOf(m) > before &&
            typesAfter(socket, sessionId, before).filter((t) => t === 'turnEnd').length ===
              (running === 'none' ? 1 : 2),
        );
        const handover = skip ? [] : ['rulesInjected'];
        const stopped = running === 'none' ? [] : stubEvents(sessionId).map((e) => e.type);
        expect(typesAfter(socket, sessionId, before)).toEqual([
          ...stopped,
          ...(noted ? ['turnInterrupted'] : []),
          'sent',
          ...handover,
          ...stubEvents(sessionId).map((e) => e.type),
        ]);
        if (noted) {
          expect(socket.received.find((m) => m.type === 'turnEnd')).toMatchObject({
            sessionId,
            cancelled: true,
            undelivered: turn.ids,
          });
        }
        const session = await h.api(u.user, 'GET', `/api/v1/sessions/${sessionId}`);
        expect(session.json.title).toBe(first);
      } finally {
        await socket.close();
      }
    });

    // Medium tier. Bug caught: a message sent while an interrupt waits for the stopped turn to end
    // overtaking it (starting a turn of its own, or carried into the note's message ahead of the
    // interrupt), instead of waiting its turn and going into the new turn after it.
    test('keeps a message sent during the interrupt behind it', async () => {
      const u = await setUpAgent();
      const socket = await opened(h.connect(u.user));
      try {
        const { sessionId } = await heldSession(socket, u);
        pickWith = async (message) => {
          if (message.endsWith('now')) await Bun.sleep(80);
          return { ruleIds: [], model: null, usage: null };
        };
        const text = `${HOLD} change of plan now`;
        socket.send({ type: 'send', sessionId, text, interrupt: true });
        socket.send({ type: 'send', sessionId, text: 'and one more thing' });
        await eventually(async () => held.get(sessionId)?.sent.length === 1);
        expect(runsOf(sessionId).map((run) => run.prompt)).toEqual([
          `${HOLD} on`,
          [INTERRUPT_NOTE_BLOCK, text],
        ]);
        expect(held.get(sessionId)?.sent).toEqual(['and one more thing']);
        held.get(sessionId)?.release();
      } finally {
        await socket.close();
      }
    });

    // Medium tier. Bug caught: "Stop and send" delivering the message the page had already queued
    // twice, because an interrupt needed text of its own: with none it carries the queued message
    // once behind the note, adds no message, asks no picker and sends no `sent`; with nothing queued
    // it only stops the step and starts no turn.
    test('an interrupt with no text carries what is queued once and sends nothing of its own', async () => {
      const u = await setUpAgent();
      const socket = await opened(h.connect(u.user));
      try {
        const { sessionId, turn } = await heldSession(socket, u);
        socket.send({ type: 'send', sessionId, text: 'queued first' });
        await eventually(async () => turn.sent.length === 1);
        await socket.next((m) => m.type === 'sent' && m.id === turn.ids[0]);
        pickWith = picking(u.login);
        const picksBefore = picks.length;
        const before = socket.received.length;
        socket.send({ type: 'send', sessionId, interrupt: true });
        await eventually(async () => runsOf(sessionId).length === 2);
        expect(runsOf(sessionId)[1]?.prompt).toEqual([INTERRUPT_NOTE_BLOCK, 'queued first']);
        expect(runsOf(sessionId)[1]?.carried).toEqual(turn.ids);
        expect(picks.length).toBe(picksBefore);
        await socket.next(
          (m) =>
            m.type === 'turnEnd' &&
            m.sessionId === sessionId &&
            typesAfter(socket, sessionId, before).filter((t) => t === 'turnEnd').length === 2,
        );
        const events = stubEvents(sessionId).map((e) => e.type);
        expect(typesAfter(socket, sessionId, before)).toEqual([
          ...events,
          'turnInterrupted',
          ...events,
        ]);

        pickWith = pickNothing;
        const alone = await heldSession(socket, u);
        const aloneBefore = socket.received.length;
        socket.send({ type: 'send', sessionId: alone.sessionId, interrupt: true, text: '' });
        await socket.next((m) => m.type === 'turnInterrupted' && m.sessionId === alone.sessionId);
        expect(alone.turn.cancelled()).toBe(true);
        expect(runsOf(alone.sessionId)).toHaveLength(1);
        expect(typesAfter(socket, alone.sessionId, aloneBefore)).toEqual([
          ...events,
          'turnInterrupted',
        ]);
      } finally {
        await socket.close();
      }
    });
  });

  describe('pausing a session', () => {
    // The `pause` of each row the socket was pushed for the session after `before`, in order.
    const pushedPauses = (client: SocketClient, sessionId: string, before: number): Array<string> =>
      client.received
        .slice(before)
        .filter((m) => m.type === 'rowUpdated' && m.kind === 'session' && m.row.id === sessionId)
        .map((m) => m.row.pause as string);

    // High tier (a state machine in the delivery path), one step per edge, read from the pushed row
    // and from GET alike. Bug caught: a pause of a running session read as paused before its closing
    // reply, or of an idle one as pausing; a run that closes while paused reading none on the way
    // (the page would unlock and send into a session that holds); a resume that leaves it pausing or
    // paused; a resume while still pausing that does not hand the held message to the running turn
    // under the id its `sent` carried; a repeated pause, or a resume of a session that is not paused,
    // changing the state or starting a run; the stored flag shown instead of the derived field.
    test('goes from none to pausing to paused and back at the right moments', async () => {
      const u = await setUpUser();
      const socket = await opened(h.connect(u.user));
      try {
        const { sessionId, turn } = await heldSession(socket, u);
        const step = async (message: object, pause: string): Promise<void> => {
          const before = socket.received.length;
          socket.send(message);
          await socket.next(
            (m) =>
              m.type === 'rowUpdated' &&
              m.row.id === sessionId &&
              m.row.pause === pause &&
              socket.received.indexOf(m) >= before,
          );
          const view = await h.api(u.user, 'GET', `/api/v1/sessions/${sessionId}`);
          expect([message, view.json.pause, 'paused' in view.json]).toEqual([
            message,
            pause,
            false,
          ]);
        };
        const pause = { type: 'pause', sessionId };
        const resume = { type: 'resume', sessionId };

        await step(pause, 'pausing');
        await step(pause, 'pausing');
        // a message sent while pausing waits, and a resume before the run ends hands it to that run
        socket.send({ type: 'send', sessionId, text: 'held mid-run' });
        const asked = socket.received.length;
        const sent = await socket.next(
          (m) =>
            m.type === 'sent' && m.sessionId === sessionId && socket.received.indexOf(m) >= asked,
        );
        expect(turn.sent).toEqual([]);
        await step(resume, 'none');
        expect([turn.sent, turn.ids]).toEqual([['held mid-run'], [sent.id]]);

        await step(pause, 'pausing');
        const closing = socket.received.length;
        turn.release();
        await socket.next(
          (m) =>
            m.type === 'rowUpdated' &&
            m.row.id === sessionId &&
            m.row.state === 'idle' &&
            socket.received.indexOf(m) >= closing,
        );
        expect(pushedPauses(socket, sessionId, closing)).not.toContain('none');
        await step(pause, 'paused');
        await step(resume, 'none');
        await step(resume, 'none');
        await step(pause, 'paused');
        await step(resume, 'none');
        // only the one held turn ran: nothing was held when it closed, so no resume started one
        expect(runsOf(sessionId)).toHaveLength(1);
      } finally {
        await socket.close();
      }
    });
  });
});

describe("a session's transcript", () => {
  const rule = { name: 'Login security', content: 'Hash passwords with argon2id.' };
  // a note the hub appended after the rules block, as dispatch sends one
  const libraryNoteSample =
    libraryNote(
      [],
      libraryItems({
        definition: 'You are Helper, edited.',
        rules: [],
        runbooks: [],
        lineContext: [],
        notes: [],
      }),
    ) ?? '';
  const at = (second: number): string => `2026-10-29T06:00:0${second}.000Z`;
  const wakeUp = wakeUpMessage({
    sessionId: crypto.randomUUID(),
    ended: 'finished',
    interruptions: 0,
    reply: 'wrote the login page',
    error: null,
    errorKind: null,
    runMs: 1200,
    tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
    backBrief: false,
    context: null,
  });

  // The entries of a real two-message turn as the SDK mirrors them, in the shapes a live run
  // stored (sessionStore.append): the user's prompt with the hub's rules block, bookkeeping, a
  // tool call with the thinking and words before it and its result, a message sent mid-turn, and
  // the final answer.
  // the ids a client matches a stored user message to its live copy by (messageDelivered's id)
  const openingUuid = crypto.randomUUID();
  const midTurnUuid = crypto.randomUUID();
  const interruptUuid = crypto.randomUUID();
  const entries = (sessionId: string): Array<SessionStoreEntry> => [
    { type: 'custom-title', customTitle: 'Work', sessionId },
    {
      type: 'queue-operation',
      operation: 'enqueue',
      content: withLibraryNote(withRules('build login', [rule]), libraryNoteSample),
      sessionId,
    },
    {
      type: 'user',
      uuid: openingUuid,
      timestamp: at(1),
      message: {
        role: 'user',
        content: withLibraryNote(withRules('build login', [rule]), libraryNoteSample),
      },
    },
    { type: 'attachment', uuid: crypto.randomUUID(), attachment: { type: 'environment' } },
    {
      type: 'assistant',
      uuid: crypto.randomUUID(),
      timestamp: at(2),
      message: {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'List the files first.', signature: 'sig' },
          { type: 'text', text: 'Listing.' },
          // thinking the model kept to itself: no text, so nothing to show
          { type: 'thinking', thinking: '', signature: 'sig' },
          { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } },
        ],
      },
    },
    {
      type: 'user',
      uuid: crypto.randomUUID(),
      timestamp: at(3),
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 't1', content: 'a secret file listing' }],
      },
    },
    {
      type: 'attachment',
      uuid: crypto.randomUUID(),
      timestamp: at(4),
      attachment: {
        type: 'queued_command',
        commandMode: 'prompt',
        prompt: 'also add logout',
        source_uuid: midTurnUuid,
      },
    },
    {
      type: 'assistant',
      uuid: crypto.randomUUID(),
      timestamp: at(5),
      message: { role: 'assistant', content: [{ type: 'text', text: 'Done: login and logout.' }] },
    },
    {
      type: 'user',
      uuid: crypto.randomUUID(),
      isMeta: true,
      timestamp: at(6),
      message: { role: 'user', content: 'a caveat the CLI wrote itself' },
    },
    // the CLI's marker of an interrupted request, which is not something the user said
    {
      type: 'user',
      uuid: crypto.randomUUID(),
      timestamp: at(6),
      message: { role: 'user', content: '[Request interrupted by user]' },
    },
    // the first message of a turn an interrupt started: the hub's note, a message the stopped
    // turn never delivered (with its rules), then the new message
    {
      type: 'user',
      uuid: interruptUuid,
      timestamp: at(7),
      message: {
        role: 'user',
        content: [
          { type: 'text', text: INTERRUPT_NOTE_BLOCK },
          { type: 'text', text: withRules('also hash them', [rule]) },
          { type: 'text', text: 'stop, use sessions' },
        ],
      },
    },
    // the report of a session the agent dispatched, which the hub sent while the agent was working
    {
      type: 'attachment',
      uuid: crypto.randomUUID(),
      timestamp: at(8),
      attachment: { type: 'queued_command', commandMode: 'prompt', prompt: wakeUp },
    },
  ];

  // Medium tier (an endpoint), with the authorization negative. Bug caught: a transcript that
  // drops stored thinking (so a reload or a finished agent's pane shows none), shows a blank one, or
  // numbers it out of its row's order (an entry of thinking, text and a call comes back in that
  // order, not with its words ahead of its thinking), shows the hub's appended rules or its interrupt note as the user's own words (a rules block in
  // the middle of an interrupt's message included), or a hub message (the report of a dispatched
  // session) as something the user typed, loses the interrupted or mid-turn marker or the order,
  // lists a tool result's text, the CLI's bookkeeping or its interruption marker as words, leaves a
  // tool call out of the order it happened in, pages wrongly (after, limit), or answers another
  // user's session, or loses the id a user message carries (the client's only way to match it to
  // its live copy, so a lost one shows the message twice).
  test("returns the words in order with the hub's additions cut off, pages, and refuses another user", async () => {
    const u = await setUpUser();
    const socket = await opened(h.connect(u.user));
    let sessionId: string;
    try {
      sessionId = await startSession(socket, u.agentId, u.projectId);
    } finally {
      await socket.close();
    }
    const { sessionStore } = await import('../modules/claude/sessionStore');
    await sessionStore.append({ projectKey: 'unused', sessionId }, entries(sessionId));

    const path = `/api/v1/sessions/${sessionId}/messages`;
    const all = await h.api(u.user, 'GET', path);
    expect(all.status).toBe(200);
    const transcript = v.parse(TranscriptSchema, all.json);
    expect(transcript.total).toBe(9);
    expect(transcript.messages).toEqual([
      {
        type: 'message',
        index: 0,
        id: openingUuid,
        role: 'user',
        text: 'build login',
        timestamp: at(1),
        midTurn: false,
        rulesAdded: true,
        interrupted: false,
        fromHub: false,
        from: { kind: 'user' },
      },
      { type: 'thinking', index: 1, text: 'List the files first.', timestamp: at(2) },
      {
        type: 'message',
        index: 2,
        role: 'assistant',
        text: 'Listing.',
        timestamp: at(2),
        midTurn: false,
        rulesAdded: false,
        interrupted: false,
        fromHub: false,
        id: expect.any(String),
      },
      { type: 'toolUse', index: 3, id: 't1', name: 'Bash', label: 'ls', startedAt: at(2) },
      {
        type: 'toolResult',
        index: 4,
        id: 't1',
        ok: true,
        output: 'a secret file listing',
        durationMs: 1000,
      },
      {
        type: 'message',
        index: 5,
        id: midTurnUuid,
        role: 'user',
        text: 'also add logout',
        timestamp: at(4),
        midTurn: true,
        rulesAdded: false,
        interrupted: false,
        fromHub: false,
        from: { kind: 'user' },
      },
      {
        type: 'message',
        index: 6,
        role: 'assistant',
        text: 'Done: login and logout.',
        timestamp: at(5),
        midTurn: false,
        rulesAdded: false,
        interrupted: false,
        fromHub: false,
        id: expect.any(String),
      },
      {
        type: 'message',
        index: 7,
        id: interruptUuid,
        role: 'user',
        text: 'also hash them\n\nstop, use sessions',
        timestamp: at(7),
        midTurn: false,
        rulesAdded: true,
        interrupted: true,
        fromHub: false,
        from: { kind: 'user' },
      },
      {
        type: 'message',
        index: 8,
        role: 'user',
        text: wakeUp.slice('<hub-message>\n'.length, -'\n</hub-message>'.length),
        timestamp: at(8),
        midTurn: true,
        rulesAdded: false,
        interrupted: false,
        fromHub: true,
        // stored with no sender, as every row before senders were recorded
        from: { kind: 'hub' },
      },
    ]);
    expect(all.text).not.toContain('argon2id');
    expect(all.text).not.toContain('library-update');
    expect(all.text).not.toContain('Request interrupted');
    expect(all.text).not.toContain('hub-note');
    expect(all.text).not.toContain('<hub-message>');

    const second = await h.api(u.user, 'GET', `${path}?after=0&limit=1`);
    expect(second.json.messages.map((m: { index: number }) => m.index)).toEqual([1]);
    expect(second.json.total).toBe(9);
    expect((await h.api(u.user, 'GET', `${path}?after=8`)).json).toEqual({
      messages: [],
      total: 9,
    });
    expect((await h.api(u.user, 'GET', `${path}?limit=1001`)).status).toBe(400);

    const other = await h.newUser();
    expect((await h.api(other, 'GET', path)).status).toBe(404);
  });
});

describe("a session's API requests", () => {
  // Medium tier (an endpoint), with the authorization negative. Bug caught: requests listed out
  // of order or paged wrongly (after, limit), the session id or anything beyond the numbers
  // returned, or another user's session answered.
  test('lists the recorded requests in order, pages, and refuses another user', async () => {
    const u = await setUpUser();
    const socket = await opened(h.connect(u.user));
    let sessionId: string;
    try {
      sessionId = await startSession(socket, u.agentId, u.projectId);
    } finally {
      await socket.close();
    }
    const { default: SessionRequest } = await import('../database/models/SessionRequest');
    const runId = crypto.randomUUID();
    const at = new Date('2026-10-29T06:00:00.000Z');
    for (const requestIndex of [0, 1, 2]) {
      await SessionRequest.create({
        sessionId,
        runId,
        requestIndex,
        model: 'claude-sonnet-5-5',
        cliVersion: '2.1.312',
        inputTokens: 3,
        outputTokens: 40,
        cacheReadTokens: requestIndex === 2 ? 3616 : 4029,
        cacheCreationTokens: 127,
        cacheCreation5mTokens: 0,
        cacheCreation1hTokens: 127,
        missTokens: requestIndex === 0 ? null : requestIndex === 2 ? 540 : 0,
        missExpected: requestIndex === 0 ? 'firstRequest' : null,
        missAlarm: requestIndex === 2,
        createdAt: new Date(at.getTime() + requestIndex * 1000),
      });
    }

    const path = `/api/v1/sessions/${sessionId}/requests`;
    const all = await h.api(u.user, 'GET', path);
    expect(all.status).toBe(200);
    const { requests } = v.parse(SessionRequestsSchema, all.json);
    expect(requests.map((r) => [r.requestIndex, r.missTokens, r.missAlarm])).toEqual([
      [0, null, false],
      [1, 0, false],
      [2, 540, true],
    ]);
    expect(requests[2]).toMatchObject({
      runId,
      cacheReadTokens: 3616,
      missExpected: null,
      createdAt: '2026-10-29T06:00:02.000Z',
    });
    expect(all.text).not.toContain(sessionId);

    const [first] = requests;
    const page = await h.api(u.user, 'GET', `${path}?after=${first?.id}&limit=1`);
    expect(page.json.requests.map((r: { requestIndex: number }) => r.requestIndex)).toEqual([1]);
    expect((await h.api(u.user, 'GET', `${path}?limit=0`)).status).toBe(400);

    const other = await h.newUser();
    expect((await h.api(other, 'GET', path)).status).toBe(404);
  });
});

describe("a session's state, runs and tree", () => {
  // The session's view once `ready` holds for it, reading the route itself, never a timer.
  const viewWhen = async (
    user: number,
    sessionId: string,
    ready: (view: SessionView) => boolean,
  ): Promise<SessionView> => {
    for (let i = 0; i < 1000; i += 1) {
      const view = v.parse(
        SessionViewSchema,
        (await h.api(user, 'GET', `/api/v1/sessions/${sessionId}`)).json,
      );
      if (ready(view)) return view;
    }
    throw new Error(`session ${sessionId} never reached the expected state`);
  };

  // Sends a HOLD message (into the session, or as a new session of the agent) and returns the
  // session the held turn runs in, checking between round trips to the app.
  const holdRun = async (
    user: number,
    client: SocketClient,
    target: { sessionId: string } | { agentId: number; projectId: number },
    text: string,
  ): Promise<string> => {
    const before = calls.length;
    client.send({ type: 'send', ...target, text });
    for (let i = 0; i < 1000; i += 1) {
      const call = calls.slice(before).find((c) => c.prompt === text);
      if (call !== undefined && held.has(call.session.id)) return call.session.id;
      await h.api(user, 'GET', '/api/v1/health');
    }
    throw new Error('the held turn never started');
  };

  // Medium tier (the session view and the runs endpoint). Bug caught: a running session shown
  // idle or an ended one still running, the last outcome or run count wrong or stale, a cancel
  // recorded as a finish, runs listed oldest first or paged wrongly, or the run time missing; over
  // the socket, a run's open and close not pushed as session rows in order, or a closed run pushed
  // as idle beside the previous run's outcome; a read between a turn's end and its close landing
  // in the database (held here at the write) showing idle with the run's outcome still missing.
  test('shows a run as running, then how it ended, and lists the runs newest first', async () => {
    const u = await setUpUser();
    const { default: Run } = await import('../database/models/Run');
    const write = Run.update.bind(Run) as (...args: Array<unknown>) => Promise<unknown>;
    const reached = Promise.withResolvers<void>();
    const letThrough = Promise.withResolvers<void>();
    // holds every run's close at the database write until the test lets it through
    const slowClose = spyOn(Run, 'update').mockImplementation((async (...args: Array<unknown>) => {
      reached.resolve();
      await letThrough.promise;
      return write(...args);
    }) as unknown as typeof Run.update);
    const socket = await opened(h.connect(u.user));
    try {
      const sessionId = await holdRun(u.user, socket, u, `${HOLD} first`);
      const isRow = (m: { type: string; kind?: string; row?: { id: string } }): boolean =>
        m.type === 'rowUpdated' && m.kind === 'session' && m.row?.id === sessionId;
      // a run's open is pushed before it is ended: a push still reading when the close lands
      // reads again and sends only the newer row, which is the contract, not a lost state
      const pushedRunning = async (runCount: number): Promise<void> => {
        await socket.next(
          (m) => isRow(m) && m.row.state === 'running' && m.row.runCount === runCount,
        );
      };
      const running = await viewWhen(u.user, sessionId, (view) => view.runCount === 1);
      expect(running).toMatchObject({ state: 'running', lastOutcome: null });
      expect(running.lastRunAt).not.toBeNull();
      await pushedRunning(1);
      held.get(sessionId)?.release();
      // the turn has ended and its close has reached the write but not landed: still one open run
      await reached.promise;
      const closing = v.parse(
        SessionViewSchema,
        (await h.api(u.user, 'GET', `/api/v1/sessions/${sessionId}`)).json,
      );
      expect(closing).toMatchObject({ state: 'running', lastOutcome: null, runCount: 1 });
      letThrough.resolve();
      const finished = await viewWhen(u.user, sessionId, (view) => view.lastOutcome !== null);
      expect(finished).toMatchObject({ state: 'idle', lastOutcome: 'finished', runCount: 1 });

      await holdRun(u.user, socket, { sessionId }, `${HOLD} second`);
      await viewWhen(u.user, sessionId, (view) => view.state === 'running');
      await pushedRunning(2);
      socket.send({ type: 'cancel', sessionId });
      const stopped = await viewWhen(u.user, sessionId, (view) => view.lastOutcome === 'stopped');
      expect(stopped).toMatchObject({ state: 'idle', runCount: 2 });

      // the same states arrived on the socket, as session rows in order, none a closed run's
      // row with the previous run's outcome (a push read before the close landed)
      await socket.next((m) => isRow(m) && m.row.lastOutcome === 'stopped');
      const pushed: Array<SessionView> = socket.received.filter(isRow).map((m) => m.row);
      const at = (state: string, lastOutcome: string | null, runCount: number): number =>
        pushed.findIndex(
          (row) =>
            row.state === state && row.lastOutcome === lastOutcome && row.runCount === runCount,
        );
      const order = [
        at('running', null, 1),
        at('idle', 'finished', 1),
        at('running', 'finished', 2),
        at('idle', 'stopped', 2),
      ];
      expect(order.every((index, i) => index > (order[i - 1] ?? -1))).toBe(true);
      expect(at('idle', null, 1)).toBe(-1);
      expect(at('idle', 'finished', 2)).toBe(-1);

      const path = `/api/v1/sessions/${sessionId}/runs`;
      const { runs } = v.parse(SessionRunsSchema, (await h.api(u.user, 'GET', path)).json);
      expect(runs.map((run) => [run.outcome, run.error, run.reply])).toEqual([
        ['stopped', null, ''],
        ['finished', null, ''],
      ]);
      expect(runs.every((run) => run.runMs !== null && run.endedAt !== null)).toBe(true);
      const [newest, oldest] = runs;
      expect(stopped.lastRunAt).toBe(newest?.endedAt ?? '');
      const page = await h.api(u.user, 'GET', `${path}?limit=1`);
      expect(page.json.runs.map((run: { id: number }) => run.id)).toEqual([newest?.id]);
      const older = await h.api(u.user, 'GET', `${path}?after=${newest?.id}`);
      expect(older.json.runs.map((run: { id: number }) => run.id)).toEqual([oldest?.id]);
      expect((await h.api(u.user, 'GET', `${path}?after=0`)).status).toBe(400);
    } finally {
      letThrough.resolve();
      slowClose.mockRestore();
      await socket.close();
    }
  });

  // Medium tier (the session list read). Bug caught: an observer session (parentless, never
  // dispatched) listed as a top-level chat of its own beside the one it watches, doubling the
  // owner's chats; or fixed by giving it a parent link, which would put it in the watched
  // session's dispatch tree and cost; or an observer's view that does not name what it watches.
  test('lists an observer session under the session it watches, not as a top-level one', async () => {
    const u = await setUpUser();
    const socket = await opened(h.connect(u.user));
    let watched: string;
    try {
      watched = await startSession(socket, u.agentId, u.projectId);
    } finally {
      await socket.close();
    }
    const { default: Session } = await import('../database/models/Session');
    const { sequelize } = await import('../database/models');
    const { accountId } = (await Session.findByPk(watched)) ?? { accountId: 0 };
    const observer = crypto.randomUUID();
    const rolledOver = crypto.randomUUID();
    for (const id of [observer, rolledOver]) {
      await Session.create({ id, accountId, userId: u.user, mode: 'observe', noProject: true });
    }
    await sequelize.query(
      `INSERT INTO "observerSessions" ("userId", "observerAgentId", "rootSessionId", "sessionId")
       VALUES (:userId, :agentId, :watched, :observer)`,
      { replacements: { userId: u.user, agentId: u.agentId, watched, observer } },
    );

    const top = await h.api(u.user, 'GET', '/api/v1/sessions?topLevel=true');
    expect(top.json.map((view: SessionView) => view.id)).toEqual([watched]);
    const every = await h.api(u.user, 'GET', '/api/v1/sessions?limit=200');
    const viewOf = (id: string): SessionView | undefined =>
      every.json.find((view: SessionView) => view.id === id);
    expect(viewOf(observer)?.observes).toBe(watched);
    expect(viewOf(observer)?.parentSessionId).toBeNull();
    expect(viewOf(rolledOver)?.observes).toBeNull();
    expect(viewOf(watched)?.observes).toBeNull();
    const tree = await h.api(u.user, 'GET', `/api/v1/sessions/${watched}/tree`);
    expect(tree.json.map((entry: SessionView) => entry.id)).toEqual([watched]);
  });

  // Medium tier. Bug caught: the list reads fewer columns than a session's own view, so a column the
  // view needs left out of the list (the brief flag, a hold, a hand-over, a title, a context
  // size) shows on the list as a value the session's own view contradicts.
  test('every list entry equals the session own view, the brief flag and holds included', async () => {
    const u = await setUpUser();
    const socket = await opened(h.connect(u.user));
    let root: string;
    try {
      root = await startSession(socket, u.agentId, u.projectId);
    } finally {
      await socket.close();
    }
    const { default: Session } = await import('../database/models/Session');
    const { accountId } = (await Session.findByPk(root)) ?? { accountId: 0 };
    const make = async (fields: Record<string, unknown>): Promise<string> => {
      const id = crypto.randomUUID();
      await Session.create({ id, accountId, userId: u.user, ...fields });
      return id;
    };
    const dispatched = await make({
      parentSessionId: root,
      originalBrief: 'do the thing',
      title: 'Dispatched',
      contextTokens: 1234,
      contextWindow: 200000,
    });
    const held = await make({
      paused: true,
      ownerHold: true,
      title: 'Held',
      projectId: u.projectId,
    });
    const handedOver = await make({ parentSessionId: root, handedOver: true, mode: 'consult' });
    const retired = await make({ retired: true, noProject: true });

    const listed = await h.api(u.user, 'GET', '/api/v1/sessions?limit=200');
    const topLevel = await h.api(u.user, 'GET', '/api/v1/sessions?topLevel=true');
    expect(listed.json).toHaveLength(5);
    for (const id of [root, dispatched, held, handedOver, retired]) {
      const own = await h.api(u.user, 'GET', `/api/v1/sessions/${id}`);
      expect(listed.json.find((view: SessionView) => view.id === id)).toEqual(own.json);
    }
    expect(topLevel.json.map((view: SessionView) => view.id).toSorted()).toEqual(
      [root, held, handedOver, retired].toSorted(),
    );
    for (const view of topLevel.json) {
      expect(view).toEqual(listed.json.find((entry: SessionView) => entry.id === view.id));
    }
    const dispatchedView = listed.json.find((view: SessionView) => view.id === dispatched);
    expect(dispatchedView.dispatched).toBe(true);
    expect(listed.json.find((view: SessionView) => view.id === held).dispatched).toBe(false);
    expect(listed.json.find((view: SessionView) => view.id === held).hold).not.toBeNull();
  });

  // Medium tier (the list, children and tree reads, and the cost push). Bug caught: a dispatched
  // session or a hub-launched verifier session (parentless on purpose) listed among the top-level
  // ones, children out of order or missing, the tree missing a
  // grandchild, a cost left out of a subtree or counted twice, or a parent link written into a loop
  // hanging the request or counting a session more than once; a usage row that pushes no row for its
  // session or leaves an ancestor's subtree cost stale on the client, pushes a session it does not
  // move, or a pushed row that differs from the tree route's entry for that session.
  test('lists top-level sessions, children and the whole tree with its costs, through a loop', async () => {
    const u = await setUpUser();
    const socket = await opened(h.connect(u.user));
    let root: string;
    try {
      root = await startSession(socket, u.agentId, u.projectId);
    } finally {
      await socket.close();
    }
    const { default: Session } = await import('../database/models/Session');
    const { default: Usage } = await import('../database/models/Usage');
    const { sequelize } = await import('../database/models');
    const { accountId } = (await Session.findByPk(root)) ?? { accountId: 0 };
    const base = Date.now();
    const session = async (parentSessionId: string | null, order: number): Promise<string> => {
      const id = crypto.randomUUID();
      await Session.create({ id, accountId, userId: u.user, parentSessionId });
      await sequelize.query(`UPDATE "sessions" SET "createdAt" = :at WHERE "id" = :id`, {
        replacements: { at: new Date(base + order * 1000), id },
      });
      return id;
    };
    const childOne = await session(root, 1);
    const childTwo = await session(root, 2);
    const grandchild = await session(childOne, 3);
    const otherTop = await session(null, 4);
    const verifier = await session(null, 5);
    const { default: Task } = await import('../database/models/Task');
    const { default: TaskVerification } = await import('../database/models/TaskVerification');
    const { id: taskId } = await Task.create({
      userId: u.user,
      title: 'Card',
      projectId: u.projectId,
    });
    await TaskVerification.create({
      userId: u.user,
      taskId,
      round: 1,
      agentId: u.agentId,
      lens: 'code',
      sessionId: verifier,
    });
    const spend = async (sessionId: string, costMicros: number): Promise<void> => {
      await Usage.create({
        accountId,
        sessionId,
        model: 'haiku',
        resultUuid: crypto.randomUUID(),
        inputTokens: 1,
        outputTokens: 1,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        costMicros,
        thinkingTokens: 0,
        webSearchRequests: 0,
        durationMs: 1,
        durationApiMs: 1,
        numTurns: 1,
        isError: false,
      });
    };
    await spend(root, 100);
    await spend(root, 5);
    await spend(childOne, 20);
    await spend(grandchild, 3);

    const ids = (response: { json: Array<{ id: string }> }): Array<string> =>
      response.json.map((view) => view.id);
    const top = await h.api(u.user, 'GET', '/api/v1/sessions?topLevel=true');
    expect(ids(top).toSorted()).toEqual([root, otherTop].toSorted());
    const every = await h.api(u.user, 'GET', '/api/v1/sessions?limit=200');
    expect(ids(every)).toHaveLength(6);
    expect(every.json.find((view: SessionView) => view.id === verifier)?.verifiesTaskId).toBe(
      taskId,
    );
    expect((await h.api(u.user, 'GET', '/api/v1/sessions?topLevel=yes')).status).toBe(400);

    const children = await h.api(u.user, 'GET', `/api/v1/sessions/${root}/children`);
    expect(children.json.map((view: SessionView) => [view.id, view.state, view.runCount])).toEqual([
      [childOne, 'idle', 0],
      [childTwo, 'idle', 0],
    ]);

    const tree = async (): Promise<Array<[string, string | null, number, number]>> => {
      const response = await h.api(u.user, 'GET', `/api/v1/sessions/${root}/tree`);
      expect(response.status).toBe(200);
      return response.json.map((entry: unknown) => {
        const parsed = v.parse(SessionTreeEntrySchema, entry);
        return [parsed.id, parsed.parentSessionId, parsed.ownCostMicros, parsed.subtreeCostMicros];
      });
    };
    expect(await tree()).toEqual([
      [root, null, 105, 128],
      [childOne, root, 20, 23],
      [childTwo, root, 0, 0],
      [grandchild, childOne, 3, 3],
    ]);

    // a turn's usage written for the grandchild (its result reports 10 in all, 3 already
    // recorded) is pushed as the grandchild's row and each ancestor's, and no other session's
    const { baselineFrom, recordUsage } = await import('../modules/claude/usage');
    const watching = await opened(h.connect(u.user));
    try {
      const used = { inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 0 };
      await recordUsage(
        {
          type: 'result',
          subtype: 'success',
          is_error: false,
          uuid: crypto.randomUUID(),
          duration_ms: 1,
          duration_api_ms: 1,
          num_turns: 1,
          modelUsage: {
            haiku: { ...used, cacheCreationInputTokens: 0, webSearchRequests: 0, costUSD: 1e-5 },
          },
        } as unknown as Parameters<typeof recordUsage>[0],
        { id: grandchild, accountId },
        baselineFrom([{ type: 'cost-state', modelUsage: { haiku: { costUSD: 3e-6 } } }]),
      );
      const pushedRow = async (id: string, subtree: number): Promise<unknown> =>
        (
          await watching.next(
            (m) =>
              m.type === 'rowUpdated' && m.row?.id === id && m.row.subtreeCostMicros === subtree,
          )
        ).row;
      const pushed = [
        await pushedRow(grandchild, 10),
        await pushedRow(childOne, 30),
        await pushedRow(root, 135),
      ];
      const entries = (await h.api(u.user, 'GET', `/api/v1/sessions/${root}/tree`)).json;
      for (const row of pushed) {
        expect(row).toEqual(
          entries.find(
            (entry: { id: string }) => entry.id === v.parse(SessionTreeEntrySchema, row).id,
          ),
        );
      }
      expect(watching.received.filter((m) => [childTwo, otherTop].includes(m.row?.id))).toEqual([]);
    } finally {
      await watching.close();
    }

    // a loop written by hand: the root under its own grandchild
    await sequelize.query(
      `UPDATE "sessions" SET "parentSessionId" = :grandchild WHERE "id" = :root`,
      {
        replacements: { grandchild, root },
      },
    );
    expect(await tree()).toEqual([
      [root, grandchild, 105, 135],
      [childOne, root, 20, 135],
      [childTwo, root, 0, 0],
      [grandchild, childOne, 10, 135],
    ]);
  });
});

describe('renaming and retiring a session', () => {
  let owner: { user: number; projectId: number; agentId: number };
  let other: number;
  let socket: SocketClient;
  let sessionId: string;

  beforeAll(async () => {
    owner = await setUpUser();
    other = (await setUpUser()).user;
    socket = await opened(h.connect(owner.user));
    sessionId = await startSession(socket, owner.agentId, owner.projectId);
  });

  afterAll(async () => {
    await socket.close();
  });

  const view = async (): Promise<SessionView> =>
    v.parse(
      SessionViewSchema,
      (await h.api(owner.user, 'GET', `/api/v1/sessions/${sessionId}`)).json,
    );

  // Medium tier (an endpoint), with the authorization negative. Bug caught: a rename or a retire
  // that is not saved or not returned as the session's view, a body with a blank name or no field
  // accepted, another user able to edit the session, a retire that bumps updatedAt (the session's
  // last activity, which orders the list), and a message to a retired session that leaves it
  // retired, so the user talks to a session the default list still hides.
  test('renames and retires a session, refuses bad edits, and a message brings it back', async () => {
    const before = await view();
    expect(before.retired).toBe(false);

    const renamed = await h.api(owner.user, 'PATCH', `/api/v1/sessions/${sessionId}`, {
      title: '  Billing export fix  ',
    });
    expect(renamed.status).toBe(200);
    expect([renamed.json.title, renamed.json.retired]).toEqual(['Billing export fix', false]);

    const retired = await h.api(owner.user, 'PATCH', `/api/v1/sessions/${sessionId}`, {
      retired: true,
    });
    expect([retired.status, retired.json.title, retired.json.retired]).toEqual([
      200,
      'Billing export fix',
      true,
    ]);
    expect((await view()).updatedAt).toBe(before.updatedAt);

    for (const body of [{}, { title: '   ' }, { title: 'x'.repeat(201) }, { retired: 'yes' }]) {
      expect((await h.api(owner.user, 'PATCH', `/api/v1/sessions/${sessionId}`, body)).status).toBe(
        400,
      );
    }
    const stranger = await h.api(other, 'PATCH', `/api/v1/sessions/${sessionId}`, {
      title: 'mine now',
    });
    expect(stranger.status).toBe(404);
    expect([(await view()).title, (await view()).retired]).toEqual(['Billing export fix', true]);

    socket.send({ type: 'send', sessionId, text: 'are you there' });
    await socket.next(
      (m) =>
        m.type === 'turnEnd' &&
        socket.received.filter((x) => x.type === 'turnEnd').indexOf(m) === 1,
    );
    expect([(await view()).retired, (await view()).title]).toEqual([false, 'Billing export fix']);
  });

  // Medium tier (a contract between modules). Bug caught (card #696): every continued message, a
  // dispatched agent's report included, cleared `retired`, so a session the owner retired to clear
  // his list kept coming back; only the owner's own message revives it.
  test('a hub message to a retired session leaves it retired', async () => {
    await h.api(owner.user, 'PATCH', `/api/v1/sessions/${sessionId}`, { retired: true });
    const turnsEnded = (): number => socket.received.filter((m) => m.type === 'turnEnd').length;
    const endedBefore = turnsEnded();
    const { sendHubMessage } = await import('../modules/sessions/dispatch');
    await sendHubMessage(owner.user, sessionId, 'report from a dispatched agent', null);
    await socket.next((m) => m.type === 'turnEnd' && turnsEnded() > endedBefore);
    expect((await view()).retired).toBe(true);
  });
});

describe('retiring a session with sub-agents', () => {
  let owner: { user: number; projectId: number; agentId: number };
  let socket: SocketClient;

  beforeAll(async () => {
    owner = await setUpUser();
    socket = await opened(h.connect(owner.user));
  });

  afterAll(async () => {
    await socket.close();
  });

  const retiredOf = async (...ids: Array<string>): Promise<Array<boolean>> => {
    const { default: Session } = await import('../database/models/Session');
    return Promise.all(ids.map(async (id) => (await Session.findByPk(id))?.retired ?? false));
  };

  // A lead, its child and the child's child, the way a dispatch links them (parentSessionId).
  const tree = async (
    grandchildText: string,
  ): Promise<{ lead: string; child: string; grandchild: string }> => {
    const lead = await startSession(socket, owner.agentId, owner.projectId);
    const child = await startSession(socket, owner.agentId, owner.projectId);
    await settleHubWork();
    const before = calls.length;
    socket.send({
      type: 'send',
      agentId: owner.agentId,
      projectId: owner.projectId,
      text: grandchildText,
    });
    let grandchild: string | undefined;
    for (let i = 0; i < 1000 && grandchild === undefined; i += 1) {
      grandchild = calls.slice(before).find((call) => call.prompt === grandchildText)?.session.id;
      if (grandchild === undefined) await h.api(owner.user, 'GET', '/api/v1/health');
    }
    if (grandchild === undefined) throw new Error('the grandchild never started');
    const { sequelize } = await import('../database/models');
    await sequelize.query(`UPDATE "sessions" SET "parentSessionId" = :parent WHERE "id" = :id`, {
      replacements: { parent: lead, id: child },
    });
    await sequelize.query(`UPDATE "sessions" SET "parentSessionId" = :parent WHERE "id" = :id`, {
      replacements: { parent: child, id: grandchild },
    });
    return { lead, child, grandchild };
  };

  // High tier (data integrity: one write over a tree). Bug caught (card #845): sub-agents never
  // retired with their lead, so they pile up with their scratch databases; a retire that reaches only
  // the first level; a bring-back that also brings back the sub-agents.
  test('retires the whole idle tree, at any depth, and bringing the lead back leaves them retired', async () => {
    const { lead, child, grandchild } = await tree('grandchild turn that ends on its own');
    for (let i = 0; i < 1000; i += 1) {
      const view = await h.api(owner.user, 'GET', `/api/v1/sessions/${grandchild}`);
      if (view.json.state === 'idle' && view.json.runCount === 1) break;
    }
    const retired = await h.api(owner.user, 'PATCH', `/api/v1/sessions/${lead}`, { retired: true });
    expect(retired.status).toBe(200);
    expect(await retiredOf(lead, child, grandchild)).toEqual([true, true, true]);

    const back = await h.api(owner.user, 'PATCH', `/api/v1/sessions/${lead}`, { retired: false });
    expect(back.status).toBe(200);
    expect(await retiredOf(lead, child, grandchild)).toEqual([false, true, true]);
  });

  // High tier (data integrity). Bug caught (card #2429): retiring a chat left its observer live, and
  // the live observer dragged the retired chat back into the owner's list; the owner's PATCH or
  // message bringing the chat back left its observer retired. An observer of another chat is left.
  test('retires the observer with its chat and brings it back with the chat, by PATCH or by a message', async () => {
    const { default: Session } = await import('../database/models/Session');
    const { saveObserverSession } = await import('../modules/observers/store');
    const chat = await startSession(socket, owner.agentId, owner.projectId);
    const otherChat = await startSession(socket, owner.agentId, owner.projectId);
    const observerOf = async (root: string): Promise<string> => {
      const chatRow = await Session.findByPk(root);
      if (chatRow === null) throw new Error('the chat is missing');
      const observer = await Session.create({
        id: crypto.randomUUID(),
        userId: owner.user,
        accountId: chatRow.accountId,
        agentId: owner.agentId,
        mode: 'observe',
      });
      await saveObserverSession(
        { userId: owner.user, observerAgentId: owner.agentId, rootSessionId: root },
        observer.id,
      );
      return observer.id;
    };
    const observer = await observerOf(chat);
    const otherObserver = await observerOf(otherChat);

    await h.api(owner.user, 'PATCH', `/api/v1/sessions/${chat}`, { retired: true });
    expect(await retiredOf(chat, observer, otherObserver)).toEqual([true, true, false]);

    await h.api(owner.user, 'PATCH', `/api/v1/sessions/${chat}`, { retired: false });
    expect(await retiredOf(chat, observer, otherObserver)).toEqual([false, false, false]);

    await h.api(owner.user, 'PATCH', `/api/v1/sessions/${chat}`, { retired: true });
    const turnsEnded = (): number => socket.received.filter((m) => m.type === 'turnEnd').length;
    const endedBefore = turnsEnded();
    socket.send({ type: 'send', sessionId: chat, text: 'are you there' });
    await socket.next((m) => m.type === 'turnEnd' && turnsEnded() > endedBefore);
    expect(await retiredOf(chat, observer, otherObserver)).toEqual([false, false, false]);
  });

  test('High: a retired hand-off chain keeps a live observer (card #2547); a hand-off keeps worker and observer live, and retiring the successor retires both', async () => {
    const { default: Session } = await import('../database/models/Session');
    const { saveObserverSession } = await import('../modules/observers/store');
    const { handOffSession } = await import('../modules/sessions/handOff');
    const { treeRootOf } = await import('../modules/observers/tree');
    const chat = await startSession(socket, owner.agentId, owner.projectId);
    const worker = await startSession(socket, owner.agentId, owner.projectId);
    await Session.update({ parentSessionId: chat }, { where: { id: worker } });
    const chatRow = await Session.findByPk(chat);
    if (chatRow === null) throw new Error('the chat is missing');
    const observer = (
      await Session.create({
        id: crypto.randomUUID(),
        userId: owner.user,
        accountId: chatRow.accountId,
        agentId: owner.agentId,
        mode: 'observe',
      })
    ).id;
    await saveObserverSession(
      { userId: owner.user, observerAgentId: owner.agentId, rootSessionId: chat },
      observer,
    );

    const { id: successor } = await handOffSession(owner.user, chat, {
      state: 'nothing pushed',
      remaining: 'everything',
      traps: 'none',
    });
    expect(await treeRootOf(owner.user, successor)).toBe(chat);
    expect(await retiredOf(chat, successor, worker, observer)).toEqual([true, false, false, false]);

    await h.api(owner.user, 'PATCH', `/api/v1/sessions/${successor}`, { retired: true });
    expect(await retiredOf(chat, successor, worker, observer)).toEqual([true, true, true, true]);

    await h.api(owner.user, 'PATCH', `/api/v1/sessions/${successor}`, { retired: false });
    expect(await retiredOf(successor, worker, observer)).toEqual([false, true, false]);
  });

  test('High: an observer session a rollover replaced stays live with no row (card #2547), so it is retired', async () => {
    const { default: Session } = await import('../database/models/Session');
    const { saveObserverSession } = await import('../modules/observers/store');
    const chat = await startSession(socket, owner.agentId, owner.projectId);
    const chatRow = await Session.findByPk(chat);
    if (chatRow === null) throw new Error('the chat is missing');
    const observerSession = async (): Promise<string> =>
      (
        await Session.create({
          id: crypto.randomUUID(),
          userId: owner.user,
          accountId: chatRow.accountId,
          agentId: owner.agentId,
          mode: 'observe',
        })
      ).id;
    const key = { userId: owner.user, observerAgentId: owner.agentId, rootSessionId: chat };
    const replaced = await observerSession();
    await saveObserverSession(key, replaced);
    const current = await observerSession();
    await saveObserverSession(key, current);
    await saveObserverSession(key, current);
    expect(await retiredOf(replaced, current)).toEqual([true, false]);
  });

  // High tier (data integrity). Bug caught (card #845): a retire that goes ahead while a sub-agent
  // is mid-run, or one refused after retiring part of the tree, or a refusal that does not say which
  // sub-agent to stop.
  test('refuses while a grandchild runs, names it, and retires nothing', async () => {
    const { lead, child, grandchild } = await tree(`${HOLD} grandchild still working`);
    await h.api(owner.user, 'PATCH', `/api/v1/sessions/${grandchild}`, { title: 'Index rebuild' });
    const refused = await h.api(owner.user, 'PATCH', `/api/v1/sessions/${lead}`, { retired: true });
    expect(refused.status).toBe(409);
    expect(refused.json.error).toContain('"Index rebuild" (Helper, session ' + grandchild + ')');
    expect(refused.json.error).not.toContain(child);
    expect(await retiredOf(lead, child, grandchild)).toEqual([false, false, false]);

    held.get(grandchild)?.release();
  });

  // High tier (data integrity). Bug caught (card #845): the cascade following parentSessionId through
  // a session the owner handed over, which is his own top-level session (findAllSessions, migration
  // 130): retiring the lead retired it, or was refused by its running sub-agent.
  test('leaves a handed-over session below the lead, and its running subtree, alone', async () => {
    const { lead, child, grandchild } = await tree(`${HOLD} grandchild of a handed-over session`);
    const { default: Session } = await import('../database/models/Session');
    await Session.update({ handedOver: true }, { where: { id: child } });

    const retired = await h.api(owner.user, 'PATCH', `/api/v1/sessions/${lead}`, { retired: true });
    expect(retired.status).toBe(200);
    expect(await retiredOf(lead, child, grandchild)).toEqual([true, false, false]);

    held.get(grandchild)?.release();
  });
});

describe('retiring many sessions in one request', () => {
  let owner: { user: number; projectId: number; agentId: number };
  let stranger: { user: number; projectId: number; agentId: number };
  let socket: SocketClient;

  beforeAll(async () => {
    owner = await setUpUser();
    stranger = await setUpUser();
    socket = await opened(h.connect(owner.user));
  });

  afterAll(async () => {
    await socket.close();
  });

  const retiredOf = async (...ids: Array<string>): Promise<Array<boolean>> =>
    Promise.all(ids.map(async (id) => (await Session.findByPk(id))?.retired ?? false));

  const dispatchedBelow = async (
    parent: string,
    grandchildText: string,
  ): Promise<{ child: string; grandchild: string }> => {
    const child = await startSession(socket, owner.agentId, owner.projectId);
    await settleHubWork();
    const before = calls.length;
    socket.send({
      type: 'send',
      agentId: owner.agentId,
      projectId: owner.projectId,
      text: grandchildText,
    });
    let grandchild: string | undefined;
    for (let i = 0; i < 1000 && grandchild === undefined; i += 1) {
      grandchild = calls.slice(before).find((call) => call.prompt === grandchildText)?.session.id;
      if (grandchild === undefined) await h.api(owner.user, 'GET', '/api/v1/health');
    }
    if (grandchild === undefined) throw new Error('the sub-agent never started');
    await Session.update({ parentSessionId: parent }, { where: { id: child } });
    await Session.update({ parentSessionId: child }, { where: { id: grandchild } });
    return { child, grandchild };
  };

  const observerOf = async (chat: string, retired: boolean): Promise<string> => {
    const { saveObserverSession } = await import('../modules/observers/store');
    const chatRow = await Session.findByPk(chat);
    if (chatRow === null) throw new Error('the chat is missing');
    const observer = await Session.create({
      id: crypto.randomUUID(),
      userId: owner.user,
      accountId: chatRow.accountId,
      agentId: owner.agentId,
      mode: 'observe',
      retired,
    });
    await saveObserverSession(
      { userId: owner.user, observerAgentId: owner.agentId, rootSessionId: chat },
      observer.id,
    );
    return observer.id;
  };

  // High tier (data integrity, authorization). Bug caught (card #4547): an undo that brings back
  // more than the retire changed (an observer the owner had retired on its own, which single
  // un-retire revives with its chat), a response that omits the cascaded rows the sidebar must
  // swap in, a refusal that stops the other sessions or retires part of its tree, a reason that
  // differs from single retire's, and a stranger's session retired through the list.
  test('High: retires many, answers every changed row, refuses by id, and undoes exactly what it changed', async () => {
    const lead = await startSession(socket, owner.agentId, owner.projectId);
    const idleBelow = await dispatchedBelow(lead, 'bulk sub-agent that ends on its own');
    const plain = await startSession(socket, owner.agentId, owner.projectId);
    const observer = await observerOf(lead, false);
    const alreadyRetiredObserver = await observerOf(plain, true);
    const busyLead = await startSession(socket, owner.agentId, owner.projectId);
    const busyBelow = (await dispatchedBelow(busyLead, `${HOLD} bulk sub-agent still working`))
      .grandchild;
    const strangerSocket = await opened(h.connect(stranger.user));
    const strangerSession = await startSession(
      strangerSocket,
      stranger.agentId,
      stranger.projectId,
    );
    await strangerSocket.close();
    const missing = crypto.randomUUID();
    const bulk = (retired: boolean, ids: Array<string>): ReturnType<typeof h.api> =>
      h.api(owner.user, 'PATCH', '/api/v1/sessions', { ids, retired });
    const idsOf = (rows: Array<{ id: string }>): Array<string> =>
      rows.map(({ id }) => id).toSorted();

    const single = await h.api(owner.user, 'PATCH', `/api/v1/sessions/${busyLead}`, {
      retired: true,
    });
    expect(single.status).toBe(409);

    const retired = await bulk(true, [lead, plain, busyLead, strangerSession, missing, plain]);
    expect(retired.status).toBe(200);
    const result = v.parse(SessionBulkRetireResultSchema, retired.json);
    expect(idsOf(result.changed)).toEqual(
      [lead, plain, idleBelow.child, idleBelow.grandchild, observer].toSorted(),
    );
    expect(result.changed.every((row) => row.retired)).toBe(true);
    expect(result.refused).toEqual([
      { sessionId: busyLead, reason: single.json.error },
      { sessionId: strangerSession, reason: 'No such session' },
      { sessionId: missing, reason: 'No such session' },
    ]);
    expect(await retiredOf(busyLead, busyBelow, strangerSession)).toEqual([false, false, false]);

    const again = v.parse(SessionBulkRetireResultSchema, (await bulk(true, [lead, plain])).json);
    expect(again.changed).toEqual([]);

    const undone = await bulk(false, idsOf(result.changed).concat([strangerSession]));
    const undoneResult = v.parse(SessionBulkRetireResultSchema, undone.json);
    expect(idsOf(undoneResult.changed)).toEqual(idsOf(result.changed));
    expect(undoneResult.refused).toEqual([
      { sessionId: strangerSession, reason: 'No such session' },
    ]);
    expect(
      await retiredOf(
        lead,
        plain,
        idleBelow.child,
        idleBelow.grandchild,
        observer,
        alreadyRetiredObserver,
      ),
    ).toEqual([false, false, false, false, false, true]);

    for (const body of [
      {},
      { ids: [], retired: true },
      { ids: ['nope'], retired: true },
      { ids: [lead] },
    ]) {
      expect((await h.api(owner.user, 'PATCH', '/api/v1/sessions', body)).status).toBe(400);
    }
    held.get(busyBelow)?.release();
  });
});

describe('asking a session to hand off', () => {
  let owner: { user: number; projectId: number; agentId: number };
  let other: number;
  let socket: SocketClient;

  beforeAll(async () => {
    owner = await setUpUser();
    other = (await setUpUser()).user;
    socket = await opened(h.connect(owner.user));
  });

  afterAll(async () => {
    await socket.close();
  });

  const handOffPath = (sessionId: string): string => `/api/v1/sessions/${sessionId}/hand-off`;

  // Medium tier (an endpoint), with the authorization negative. Bug caught: a route that answers
  // without sending the hub's hand-off message, answers something other than the old session's
  // view (no successor exists yet), lets another user ask for a session that is not theirs, or
  // answers a retired or already handed-off session with anything but a 409 and its reason.
  test('sends the hand-off message and answers the session, refuses a stranger and a session that cannot hand off', async () => {
    const sessionId = await startSession(socket, owner.agentId, owner.projectId);
    const callsBefore = calls.length;

    const asked = await h.api(owner.user, 'POST', handOffPath(sessionId));
    expect(asked.status).toBe(200);
    const view = v.parse(SessionViewSchema, asked.json);
    expect([view.id, view.retired, view.replacedBySessionId]).toEqual([sessionId, false, null]);
    expect(
      calls
        .slice(callsBefore)
        .some(
          (call) => call.session.id === sessionId && newestText(call.prompt) === HAND_OFF_NOW_TEXT,
        ),
    ).toBe(true);

    const callsAfterAsk = calls.length;
    const stranger = await h.api(other, 'POST', handOffPath(sessionId));
    expect(stranger.status).toBe(404);
    expect(calls.length).toBe(callsAfterAsk);

    const retiredId = await startSession(socket, owner.agentId, owner.projectId);
    await h.api(owner.user, 'PATCH', `/api/v1/sessions/${retiredId}`, { retired: true });
    const retired = await h.api(owner.user, 'POST', handOffPath(retiredId));
    expect([retired.status, retired.json.error]).toEqual([409, 'This session is retired.']);

    const handedOffId = await startSession(socket, owner.agentId, owner.projectId);
    const successorId = await startSession(socket, owner.agentId, owner.projectId);
    const { default: Session } = await import('../database/models/Session');
    await Session.update({ replacedBySessionId: successorId }, { where: { id: handedOffId } });
    const handedOff = await h.api(owner.user, 'POST', handOffPath(handedOffId));
    expect([handedOff.status, handedOff.json.error]).toEqual([
      409,
      `This session was already handed off to ${successorId}.`,
    ]);
  });
});

describe('the model-call summary', () => {
  // Medium tier (an endpoint), with the authorization negative. Bug caught: the summary counting
  // another user's calls, a since filter ignored, or an aggregate wrong (timeouts in the pick rate,
  // a p95 that is not one, the estimate summed as text).
  test("sums the user's own calls only", async () => {
    const [a, b] = await Promise.all([h.newUser(), h.newUser()]);
    const { recordModelCall } = await import('../modules/modelCalls/modelCalls');
    const row = {
      purpose: 'relevance' as const,
      agentId: null,
      sessionId: null,
      model: 'claude-haiku-test',
      timeoutMs: 2500,
      inputTokens: 10,
      cacheWriteTokens: 100,
      cacheReadTokens: 1000,
      outputTokens: 5,
      estimatedUsd: 0.001,
      ruleCount: 4,
      noteCount: 0,
      pickedNoteIds: [],
      injectedNoteIds: [],
      injectedRuleIds: [],
    };
    await recordModelCall({
      ...row,
      userId: a,
      outcome: 'ok',
      latencyMs: 100,
      pickedRuleIds: [1, 2],
    });
    await recordModelCall({
      ...row,
      userId: a,
      outcome: 'ok',
      latencyMs: 200,
      pickedRuleIds: [],
    });
    await recordModelCall({
      ...row,
      userId: a,
      outcome: 'timeout',
      latencyMs: 2500,
      timeoutMs: 2500,
      inputTokens: null,
      cacheWriteTokens: null,
      cacheReadTokens: null,
      outputTokens: null,
      estimatedUsd: null,
      pickedRuleIds: [],
    });
    await recordModelCall({
      ...row,
      userId: b,
      outcome: 'error',
      latencyMs: 50,
      timeoutMs: 1000,
      pickedRuleIds: [],
    });

    const summary = await h.api(a, 'GET', '/api/v1/model-calls/summary?purpose=relevance');
    expect(summary.status).toBe(200);
    expect(summary.json).toEqual({
      purpose: 'relevance',
      since: null,
      calls: 3,
      outcomes: { ok: 2, timeout: 1, error: 0 },
      timeoutRate: 1 / 3,
      tokens: { input: 20, cacheWrite: 200, cacheRead: 2000, output: 10 },
      estimatedUsd: 0.002,
      latencyMs: { average: expect.closeTo(2800 / 3, 6), p95: expect.closeTo(2270, 6) },
      picksPerCall: 1,
      emptyPickRate: 0.5,
      timeoutCapsMs: [2500],
    });
    const theirs = await h.api(b, 'GET', '/api/v1/model-calls/summary?purpose=relevance');
    expect(theirs.json).toMatchObject({
      calls: 1,
      outcomes: { ok: 0, timeout: 0, error: 1 },
      timeoutCapsMs: [1000],
    });
    const later = await h.api(
      a,
      'GET',
      `/api/v1/model-calls/summary?purpose=relevance&since=${new Date(Date.now() + 60_000).toISOString()}`,
    );
    expect(later.json).toMatchObject({ calls: 0, timeoutRate: null, picksPerCall: null });
    expect(
      (await h.api(a, 'GET', '/api/v1/model-calls/summary?purpose=relevance&since=soon')).status,
    ).toBe(400);
  });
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
          ? {
              name: 'Counted',
              description: 'd',
              content: 'c',
              trigger: { by: 'ALWAYS' },
              roleIds: [],
            }
          : { name: 'Counted', description: 'd', content: 'c', roleIds: [] };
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
  );
});
