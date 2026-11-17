import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { AgentInputSchema, AgentUpdateSchema } from '../../shared/validation/Agent';
import type { RunOptions, startTurn, TurnPrompt } from '../modules/claude/execute';
import type { HubToolDefinition } from '../modules/claude/tools';
import type { ToolText } from '../modules/claude/tools/contract';
import { textOf as messageText } from '../modules/claude/turnInput';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * An agent's request for SSH access (ssh_access_request: claude/tools/sshAccessRequest.ts, the op in
 * sessions/sshAccessRequests.ts, the kind in hostAccess/sshRequestSpec.ts) through the real app,
 * database and hub tools, with the agent runner replaced by a stub whose turn stays open, so the tool
 * is called the way the CLI calls it while the owner decides over HTTP. High tier (authorization:
 * what an approval lets an agent do on the owner's servers): the routing of a request by who the
 * session talks to, what an approval writes, every way an approval is refused and every switch that
 * stops or withdraws a request each have a test. Every test builds its own owner, so no request of
 * one reaches another.
 */

interface Run {
  sessionId: string;
  options: RunOptions;
  // what was sent into the running turn, and the first message
  sent: Array<string>;
  prompt: string;
  cancel: () => void;
}

const runs: Array<Run> = [];

const newestText = (prompt: TurnPrompt): string =>
  typeof prompt === 'string' ? prompt : messageText(prompt.at(-1) ?? '');

const stubRunner: typeof startTurn = (prompt, session, options, { emit, openingId }) => {
  if (openingId !== undefined)
    emit({ type: 'messageDelivered', id: openingId, sessionId: session.id });
  const ended = Promise.withResolvers<boolean>();
  const run: Run = {
    sessionId: session.id,
    options,
    sent: [],
    prompt: newestText(prompt),
    cancel: () => ended.resolve(true),
  };
  runs.push(run);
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
  return {
    send: (message) => {
      run.sent.push(messageText(message));
      return crypto.randomUUID();
    },
    cancel: () => ended.resolve(true),
    done,
  };
};

let h: Harness;
const api = '/api/v1';

beforeAll(async () => {
  h = await startHarness({
    runner: stubRunner,
    measureTokens: async (texts) => Promise.resolve(texts.map((text) => text.length)),
    measureToolTokens: async (tools) => Promise.resolve(tools.length),
    measureHubToolTokens: async () => Promise.resolve(1),
  });
  shared = await newOwner();
});

afterAll(async () => {
  for (const run of runs) run.cancel();
  await h.stop();
});

// Polls the hub's own state, never a timer standing in for it.
const until = async <T>(find: () => Promise<T | undefined> | T | undefined): Promise<T> => {
  for (;;) {
    const found = await find();
    if (found !== undefined) return found;
    await Bun.sleep(2);
  }
};

// An owner of the test: their project, and a session of theirs that sub-agents are started from.
interface Owner {
  user: number;
  project: number;
  // started the first time a sub-agent needs one
  parent: string | null;
}

interface World extends Owner {
  agent: number;
  sessionId: string;
  run: Run;
}

const switchSsh = async (user: number, sshEnabled: boolean): Promise<void> => {
  expect((await h.api(user, 'PATCH', `${api}/server-settings`, { sshEnabled })).status).toBe(200);
};

const addServer = async (user: number): Promise<number> => {
  const created = await h.api(user, 'POST', `${api}/servers`, {
    name: `box ${crypto.randomUUID()}`,
    host: 'build.example.com',
    sshUser: 'deploy',
  });
  expect(created.status).toBe(201);
  return created.json.id as number;
};

const startSession = async (
  user: number,
  agent: number,
  project: number,
  parentSessionId?: string,
): Promise<{ sessionId: string; run: Run }> => {
  const { dispatch, hubAttachOf } = await import('../modules/sessions/dispatch');
  const sessionId = await dispatch({
    userId: user,
    agentId: agent,
    projectId: project,
    text: 'Look after the servers.',
    attach: hubAttachOf,
    ...(parentSessionId === undefined ? {} : { parentSessionId }),
  });
  const run = await until(() => runs.find((candidate) => candidate.sessionId === sessionId));
  return { sessionId, run };
};

// An owner with SSH on and a server. Most tests share one (an agent of its own is what keeps their
// requests apart); a test that changes what the whole owner has, SSH or the servers, takes one of its
// own, and so does one that must see every event of the owner's log.
let shared: Owner;

const newOwner = async (options: { ssh?: boolean; server?: boolean } = {}): Promise<Owner> => {
  const user = await h.newUser();
  await h.newAccount(user);
  const project = await h.newProject(user, 'alpha');
  if (options.ssh !== false) await switchSsh(user, true);
  if (options.server !== false) await addServer(user);
  return { user, project, parent: null };
};

const ownerOf = async (
  own: boolean | { ssh?: boolean; server?: boolean } = false,
): Promise<Owner> => (own === false ? shared : newOwner(own === true ? {} : own));

// An agent and a session the owner talks to directly, whose run is open.
const world = async (
  own: boolean | { ssh?: boolean; server?: boolean } = false,
): Promise<World> => {
  const owner = await ownerOf(own);
  const agent = await h.newAgent(owner.user, { name: 'Ops Engineer', projectIds: [owner.project] });
  const { sessionId, run } = await startSession(owner.user, agent, owner.project);
  return { ...owner, agent, sessionId, run };
};

// A session of another agent, started by a session of the owner's: one the owner does not talk to.
const subAgent = async (
  owner: Owner,
): Promise<{ user: number; agent: number; sessionId: string; run: Run }> => {
  if (owner.parent === null) {
    const lead = await h.newAgent(owner.user, { name: 'Lead', projectIds: [owner.project] });
    owner.parent = (await startSession(owner.user, lead, owner.project)).sessionId;
  }
  const agent = await h.newAgent(owner.user, { name: 'Sub Agent', projectIds: [owner.project] });
  return {
    user: owner.user,
    agent,
    ...(await startSession(owner.user, agent, owner.project, owner.parent)),
  };
};

const requestTool = (run: Run): HubToolDefinition | undefined =>
  (run.options.hubTools?.tools ?? []).find(
    (candidate: HubToolDefinition) => candidate.name === 'ssh_access_request',
  );

const ask = async (
  run: Run,
  input: Record<string, unknown>,
  signal: AbortSignal = new AbortController().signal,
): Promise<ToolText> => {
  const tool = requestTool(run);
  if (tool === undefined) throw new Error('the run has no ssh_access_request');
  return (await tool.handler(input, { signal })) as ToolText;
};

const textOf = (result: ToolText): string => result.content.map((part) => part.text).join('\n');

interface RequestView {
  id: number;
  kind: string;
  status: string;
  inChat: boolean;
  targetId: number | null;
  decisionNote: string | null;
  stale: boolean;
  proposed: {
    hours: number | null;
    until: { kind: string; taskId?: number; planId?: number; hours?: number };
    grantedUntil?: { kind: string; taskId?: number; planId?: number; hours?: number };
    level: string;
    chatUntil: string | null;
    name: string;
  };
  current: {
    effective: Snapshot;
    base: Snapshot;
  } | null;
}

interface Snapshot {
  kind: string | null;
  expiresAt: string | null;
  until: { kind: string; taskId?: number; planId?: number; hours?: number } | null;
  level: string | null;
}

const sessionRequests = async (w: {
  user: number;
  sessionId: string;
}): Promise<Array<RequestView>> => {
  const response = await h.api(w.user, 'GET', `${api}/sessions/${w.sessionId}/ssh-access-requests`);
  expect(response.status).toBe(200);
  return response.json as Array<RequestView>;
};

// The request a call has filed, once it is listed.
const filed = async (w: { user: number; sessionId: string }, count = 1): Promise<RequestView> =>
  until(async () => {
    const all = await sessionRequests(w);
    return all.length >= count ? all[count - 1] : undefined;
  });

const inboxIds = async (user: number): Promise<Array<number>> =>
  (
    (await h.api(user, 'GET', `${api}/library-changes?status=all`)).json as Array<{ id: number }>
  ).map(({ id }) => id);

const decide = (user: number, id: number, action: 'approve' | 'reject', body?: object) =>
  h.api(user, 'POST', `${api}/library-changes/${id}/${action}`, body);

const access = async (w: {
  user: number;
  agent: number;
}): Promise<{
  base: { id: number; level: string; expiresAt: string | null } | null;
  layer: { id: number; level: string; expiresAt: string | null } | null;
}> => (await h.api(w.user, 'GET', `${api}/agents/${w.agent}/ssh-access`)).json;

interface LogEvent {
  eventKind: string | null;
  requestId: number | null;
  accessHours: number | null;
  accessUntil: { kind: string; taskId?: number; planId?: number; hours?: number } | null;
  accessLevel: string | null;
  accessAskedUntil: { kind: string; taskId?: number; planId?: number; hours?: number } | null;
  grantId: number | null;
  reason: string | null;
  agentId: number | null;
}

// The owner's log rows of this kind, oldest first, of the agents named: the shared owner's log holds
// every test's.
const events = async (
  user: number,
  agents: Array<number>,
  show = 'requests',
): Promise<Array<LogEvent>> => {
  const response = await h.api(user, 'GET', `${api}/host/commands?show=${show}&limit=100`);
  expect(response.status).toBe(200);
  return (response.json.commands as Array<LogEvent>)
    .toReversed()
    .filter(({ agentId }) => agentId !== null && agents.includes(agentId));
};

// The events about one request, whoever asked (an agent deleted since has none to name).
const eventsOfRequest = async (user: number, requestId: number): Promise<Array<LogEvent>> => {
  const response = await h.api(user, 'GET', `${api}/host/commands?show=requests&limit=100`);
  return (response.json.commands as Array<LogEvent & { requestId: number }>).filter(
    (event) => event.requestId === requestId,
  );
};

// What a session was told by the hub: into its running turn, or as the message of a new one.
const toldOf = async (sessionId: string, words: string): Promise<string> =>
  until(() => {
    for (const run of runs.filter((candidate) => candidate.sessionId === sessionId)) {
      const text = [run.prompt, ...run.sent].find((sent) => sent.includes(words));
      if (text !== undefined) return text;
    }
    return undefined;
  });

const sql = async (statement: string): Promise<void> => {
  const { sequelize } = await import('../database/models');
  await sequelize.query(statement);
};

const agentCaller = (w: World): { userId: number; sessionId: string; agentId: number } => ({
  userId: w.user,
  sessionId: w.sessionId,
  agentId: w.agent,
});

describe('routing', () => {
  // High tier. Bug caught: a request from the session the owner chats with that is listed in the
  // Inbox while its call waits (the owner decides it twice); a call that returns before the owner
  // decides, or never returns the decision; an approval that writes a layer other than the one the
  // card shows (hours, kind), drops the agent's base, or is not in the log; a request that is not
  // shown with the standing access it was asked from.
  test('a request in a direct chat is a chat card, the call returns the approval, and the layer is the one it shows over the base', async () => {
    const w = await world();
    expect(
      (
        await h.api(w.user, 'PUT', `${api}/agents/${w.agent}/ssh-access`, {
          hours: 2,
          level: 'admin',
        })
      ).status,
    ).toBe(200);
    const base = (await access(w)).base;
    const asking = ask(w.run, { hours: 4, reason: 'Prune the Docker build cache on web-1' });

    const card = await filed(w);
    expect(card).toMatchObject({
      kind: 'sshAccess',
      status: 'pending',
      inChat: true,
      stale: false,
      proposed: { hours: 4, level: 'admin', name: 'SSH access for 4 hours' },
    });
    expect(card.proposed.chatUntil).not.toBeNull();
    const baseSnapshot = {
      kind: 'base',
      expiresAt: base?.expiresAt ?? null,
      until: { kind: 'hours', hours: 2 },
      level: 'admin',
    };
    expect(card.current).toEqual({ effective: baseSnapshot, base: baseSnapshot });
    // the Inbox does not carry it while the call waits in the chat
    expect(await inboxIds(w.user)).not.toContain(card.id);

    const approved = await decide(w.user, card.id, 'approve');
    expect([approved.status, approved.json.status]).toEqual([200, 'approved']);
    const result = await asking;
    expect(result.isError).toBeUndefined();
    expect(textOf(result)).toContain(
      `Your SSH access request ${card.id} (SSH access for 4 hours) was approved`,
    );

    const after = await access(w);
    expect(after.base).toEqual(base);
    expect(after.layer?.id).toBe(approved.json.targetId);
    expect(after.layer?.level).toBe('admin');
    const ends = Date.parse(after.layer?.expiresAt ?? '') - Date.now();
    expect(Math.abs(ends - 4 * 3_600_000)).toBeLessThan(120_000);
    expect(textOf(result)).toContain(`until ${after.layer?.expiresAt}`);
    expect((await sessionRequests(w))[0]).toMatchObject({
      status: 'approved',
      inChat: false,
      current: null,
    });

    // asked, then approved with the layer it wrote, in order; no command among them
    expect(await events(w.user, [w.agent])).toMatchObject([
      { eventKind: 'requested', requestId: card.id, accessHours: 4, agentId: w.agent },
      { eventKind: 'approved', requestId: card.id, accessHours: 4, grantId: after.layer?.id },
    ]);
    expect((await events(w.user, [w.agent]))[0]?.reason).toBe(
      'Prune the Docker build cache on web-1',
    );
    expect(await events(w.user, [w.agent], 'commands')).toEqual([]);
    expect((await events(w.user, [w.agent], 'all')).length).toBe(2);
  });

  // High tier (authorization). Bug caught: a requested level that is dropped (the agent asks for
  // observe and the owner approves admin), shown to the owner differently from what approval writes,
  // or an invalid level accepted; an approved observe layer that does not sit over an admin base.
  test('a request names its level, the card shows it, and approval writes it into the layer', async () => {
    const w = await world();
    await h.api(w.user, 'PUT', `${api}/agents/${w.agent}/ssh-access`, { hours: 2, level: 'admin' });
    const asking = ask(w.run, { hours: 3, level: 'observe', reason: 'Read the logs of web-1' });
    const card = await filed(w);
    expect(card.proposed).toMatchObject({
      hours: 3,
      level: 'observe',
      name: 'SSH observe access for 3 hours',
    });
    const approved = await decide(w.user, card.id, 'approve');
    expect(approved.status).toBe(200);
    expect(textOf(await asking)).toContain('was approved');
    const after = await access(w);
    expect(after.layer).toMatchObject({ id: approved.json.targetId, level: 'observe' });
    expect(after.base?.level).toBe('admin');
  });

  // Bug caught: a level outside observe and admin stored in a request.
  test('an unknown level asks nothing', async () => {
    const w = await world();
    const result = await ask(w.run, { hours: 1, level: 'root', reason: 'because' });
    expect(result.isError).toBe(true);
    expect(await sessionRequests(w)).toEqual([]);
  });

  // High tier. Bug caught: a sub-agent's call that waits for the owner (it is never to block), a
  // request that is not in the Inbox at once, or a decision that never reaches the agent; a request
  // that grants no limit when it asked for none.
  test("a sub-agent's request is the Inbox's at once, the call returns 'submitted as request N', and the approval comes as a hub message", async () => {
    const w = await ownerOf();
    const sub = await subAgent(w);
    const result = await ask(sub.run, { hours: null, reason: 'Check the disk on web-1' });
    const [request] = await sessionRequests(sub);
    expect(request).toMatchObject({ status: 'pending', inChat: false });
    expect(request?.proposed.chatUntil).toBeNull();
    expect(textOf(result)).toStartWith(`Submitted as request ${request?.id}`);
    expect(await inboxIds(w.user)).toContain(request?.id as number);

    expect((await decide(w.user, request?.id as number, 'approve')).status).toBe(200);
    const told = await toldOf(sub.sessionId, `Your SSH access request ${request?.id}`);
    expect(told).toContain('was approved by the owner: you have SSH access with no time limit');
    expect(told).toContain('This message is from the hub, not from the user.');
    const layer = (await access(sub)).layer;
    expect(layer).not.toBeNull();
    expect(layer?.expiresAt).toBeNull();
  });

  // High tier. Bug caught: a chat request left out of the Inbox after the wait (the owner can no
  // longer decide it), a call that never ends, or a decision after that which does not reach the
  // agent. The wait is the hub's limit, set here to a few milliseconds.
  test('with no decision the wait ends, the request moves to the Inbox, and the later decision comes as a hub message', async () => {
    const w = await world();
    const { sshAccessRequestOps } = await import('../modules/sessions/sshAccessRequests');
    const ops = sshAccessRequestOps(agentCaller(w), { toolTimeoutMs: 1000, waitMs: 30 });
    const answer = await ops.sshAccessRequest({
      hours: 1,
      reason: 'Restart the site',
      signal: undefined,
    });
    expect(answer.state).toBe('submitted');
    expect(answer.text).toContain('did not decide');
    const [request] = await sessionRequests(w);
    expect(request).toMatchObject({ id: answer.changeId, status: 'pending', inChat: false });
    expect(await inboxIds(w.user)).toContain(answer.changeId);

    expect((await decide(w.user, answer.changeId, 'reject', { note: 'Not today.' })).status).toBe(
      200,
    );
    const told = await toldOf(w.sessionId, `Your SSH access request ${answer.changeId}`);
    expect(told).toContain('was rejected by the owner; nothing was granted');
    expect(told).toContain("The user's note:\nNot today.");
  });

  // High tier. Bug caught: a request whose run ended while it waited that stays hidden in the chat.
  test('a run that ends while its request waits in the chat moves the request to the Inbox', async () => {
    const w = await world();
    const stop = new AbortController();
    const asking = ask(w.run, { hours: 1, reason: 'Look at the logs' }, stop.signal);
    const card = await filed(w);
    expect(card.inChat).toBe(true);
    stop.abort();
    expect(textOf(await asking)).toStartWith(
      `Your run ended before the owner decided request ${card.id}`,
    );
    expect((await sessionRequests(w))[0]).toMatchObject({ status: 'pending', inChat: false });
    expect(await inboxIds(w.user)).toContain(card.id);
  });

  // High tier. Bug caught: the owner's note lost on the way to the agent that waits.
  test("a rejection in the chat returns the owner's note and grants nothing", async () => {
    const w = await world();
    const asking = ask(w.run, { hours: 8, reason: 'Migrate the database' });
    const card = await filed(w);
    expect(
      (await decide(w.user, card.id, 'reject', { note: '  Too long; ask for 1 hour.  ' })).status,
    ).toBe(200);
    const text = textOf(await asking);
    expect(text).toContain('was rejected by the owner; nothing was granted');
    expect(text).toContain("The owner's note:\nToo long; ask for 1 hour.");
    expect(await access(w)).toEqual({ base: null, layer: null });
    expect(await events(w.user, [w.agent])).toMatchObject([
      { eventKind: 'requested' },
      { eventKind: 'rejected', requestId: card.id, reason: 'Too long; ask for 1 hour.' },
    ]);
  });
});

describe('one request at a time', () => {
  // High tier. Bug caught: two requests of one agent both waiting (the owner approves the older and
  // widens access); the replaced one not marked, not logged, or its waiting call not answered.
  test('a second request replaces the pending one, which is logged and answered', async () => {
    const w = await ownerOf();
    const sub = await subAgent(w);
    await ask(sub.run, { hours: 8, reason: 'First reason' });
    const second = await ask(sub.run, { hours: 1, reason: 'Second reason' });
    const [first, newer] = await sessionRequests(sub);
    expect([first?.status, newer?.status]).toEqual(['replaced', 'pending']);
    expect(textOf(second)).toContain(`It replaced your earlier request ${first?.id}`);
    expect(await events(w.user, [sub.agent])).toMatchObject([
      { eventKind: 'requested', requestId: first?.id, accessHours: 8 },
      { eventKind: 'requested', requestId: newer?.id, accessHours: 1 },
      { eventKind: 'replaced', requestId: first?.id, accessHours: 8 },
    ]);
    // the replaced one cannot be approved
    expect((await decide(w.user, first?.id as number, 'approve')).status).toBe(409);
    expect((await access(sub)).layer).toBeNull();
  });

  test('a call waiting in the chat is answered when a newer request replaces it', async () => {
    const w = await world();
    const waiting = ask(w.run, { hours: 8, reason: 'First reason' });
    const first = await filed(w);
    await ask(w.run, { hours: 1, reason: 'Second reason' }, AbortSignal.abort());
    expect(textOf(await waiting)).toContain(`was replaced by your newer request`);
    expect((await sessionRequests(w)).map(({ status }) => status)).toEqual(['replaced', 'pending']);
    expect(first.status).toBe('pending');
  });
});

describe('the layer', () => {
  // High tier. Bug caught: a layer that ends and leaves the agent with nothing although its base is
  // live, or with access although the base ended meanwhile; a request that ends the base.
  const ending = `"createdAt" = now() - interval '3 hours', "expiresAt" = now() - interval '1 hour'`;

  // An agent with a base of 5 hours, and an approved request for 1 more hour.
  const approvedOverBase = async (): Promise<Awaited<ReturnType<typeof subAgent>>> => {
    const owner = await ownerOf();
    const sub = await subAgent(owner);
    await h.api(owner.user, 'PUT', `${api}/agents/${sub.agent}/ssh-access`, {
      hours: 5,
      level: 'admin',
    });
    await ask(sub.run, { hours: 1, reason: 'More time' });
    const [request] = await sessionRequests(sub);
    await decide(owner.user, request?.id as number, 'approve');
    return sub;
  };

  test('when the approved layer ends the agent returns to its base', async () => {
    const sub = await approvedOverBase();
    const { effectiveAccess } = await import('../modules/hostAccess/sshAccess');
    expect((await effectiveAccess(sub.user, sub.agent))?.kind).toBe('layer');
    await sql(`UPDATE "sshAccess" SET ${ending} WHERE "id" = ${(await access(sub)).layer?.id}`);
    expect((await effectiveAccess(sub.user, sub.agent))?.kind).toBe('base');
  });

  test('and has no access when the base ended meanwhile', async () => {
    const sub = await approvedOverBase();
    const { effectiveAccess } = await import('../modules/hostAccess/sshAccess');
    const state = await access(sub);
    await sql(
      `UPDATE "sshAccess" SET ${ending} WHERE "id" IN (${state.base?.id}, ${state.layer?.id})`,
    );
    expect(await effectiveAccess(sub.user, sub.agent)).toBeNull();
  });
});

describe('an approval is checked again', () => {
  // High tier. Bug caught: an approval of a request whose agent is gone, whose SSH switch is off or
  // whose owner has no server that writes access anyway (or that answers a bare 500); a refused
  // request that is no longer pending (it could never be decided), or whose refusal is not logged.
  // the second is whether the row changes what the whole owner has, so it needs an owner of its own
  const rows: Array<
    [string, boolean, (broken: { user: number; agent: number }) => Promise<void>, string]
  > = [
    [
      'the agent is gone',
      false,
      async (broken) => sql(`DELETE FROM "agents" WHERE "id" = ${broken.agent}`),
      'The agent no longer exists.',
    ],
    [
      'SSH is switched off',
      true,
      async (broken) =>
        sql(`UPDATE "serverSettings" SET "sshEnabled" = false WHERE "userId" = ${broken.user}`),
      'SSH is switched off for the user',
    ],
    [
      'the user has no server',
      true,
      async (broken) => sql(`DELETE FROM "servers" WHERE "userId" = ${broken.user}`),
      'The user has added no server',
    ],
  ];
  for (const [name, own, breakIt, words] of rows) {
    test(`${name}: the approval is refused and the request stays pending`, async () => {
      const w = await ownerOf(own);
      const sub = await subAgent(w);
      await ask(sub.run, { hours: 2, reason: 'Check the disk' });
      const [request] = await sessionRequests(sub);
      await breakIt({ user: w.user, agent: sub.agent });
      const detail = await h.api(w.user, 'GET', `${api}/library-changes/${request?.id}`);
      expect([detail.json.status, detail.json.stale]).toEqual(['pending', true]);
      const refused = await decide(w.user, request?.id as number, 'approve');
      expect(refused.status).toBe(409);
      expect(refused.json.error).toContain(words);
      expect(refused.json.error).toContain('It stays pending');
      const still = await h.api(w.user, 'GET', `${api}/library-changes/${request?.id}`);
      expect(still.json.status).toBe('pending');
      expect(
        (await eventsOfRequest(w.user, request?.id as number)).find(
          ({ eventKind }) => eventKind === 'refused',
        ),
      ).toMatchObject({ requestId: request?.id, reason: expect.stringContaining(words) });
      if (name !== 'the agent is gone') expect((await access(sub)).layer).toBeNull();
    });
  }
});

describe('refusals', () => {
  // High tier. Bug caught: a request filed with hours the Tools tab's timer would refuse, or with no
  // reason; each refusal must name its field, file nothing and log nothing.
  const bad: Array<[string, Record<string, unknown>, string]> = [
    ['hours below the range', { hours: 0, reason: 'x' }, 'Must be from 1 to 720'],
    ['hours above the range', { hours: 721, reason: 'x' }, 'Must be from 1 to 720'],
    ['hours that are not whole', { hours: 1.5, reason: 'x' }, 'Must be a whole number'],
    ['no reason', { hours: 1, reason: '' }, 'reason must say why'],
    ['a reason of only spaces', { hours: 1, reason: '   ' }, 'reason must say why'],
    ['a reason past 2,000 characters', { hours: 1, reason: 'x'.repeat(2001) }, 'at most 2000'],
  ];
  for (const [name, input, words] of bad) {
    test(`${name} is refused and files nothing`, async () => {
      const w = await world();
      const result = await ask(w.run, input);
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain(words);
      expect(await sessionRequests(w)).toEqual([]);
      expect(await events(w.user, [w.agent], 'all')).toEqual([]);
    });
  }

  // High tier. Bug caught: the tool served, or its call answered, while the owner's SSH switch is
  // off, with no server, or after the owner switched asking off for the agent.
  const callFor = async (w: World): Promise<string> => {
    const { sshAccessRequestOps } = await import('../modules/sessions/sshAccessRequests');
    try {
      await sshAccessRequestOps(agentCaller(w), {
        toolTimeoutMs: 1000,
        waitMs: 30,
      }).sshAccessRequest({
        hours: 1,
        reason: 'x',
        signal: undefined,
      });
      return 'answered';
    } catch (error) {
      return (error as Error).message;
    }
  };

  test('with SSH switched off the tool is not served and a call is refused', async () => {
    const w = await world({ ssh: false });
    expect(requestTool(w.run)).toBeUndefined();
    expect(await callFor(w)).toContain('SSH is switched off for the user');
    expect(await sessionRequests(w)).toEqual([]);
  });

  test('with no server the tool is not served and a call is refused', async () => {
    const w = await world({ server: false });
    expect(requestTool(w.run)).toBeUndefined();
    expect(await callFor(w)).toContain('The user has added no server');
  });

  test('once switched off for the agent a call is refused', async () => {
    const w = await world();
    expect(requestTool(w.run)).toBeDefined();
    const off = await h.api(w.user, 'PUT', `${api}/agents/${w.agent}/ssh-request-setting`, {
      canAsk: false,
    });
    expect(off.status).toBe(200);
    expect(await callFor(w)).toContain(
      'The owner switched off asking for SSH access for this agent',
    );
    expect(await sessionRequests(w)).toEqual([]);
  });
});

describe('the switches', () => {
  // High tier. Bug caught: a waiting request that survives its agent's switch being turned off
  // (the owner approves what the agent may no longer ask), a switch that withdraws another agent's
  // or another user's requests, an Undo that restores while asking is still off, or twice, or over a
  // newer request; the withdrawn not logged or the agent not told.
  test("turning an agent's switch off withdraws its waiting requests, logs it and tells the agent", async () => {
    const w = await ownerOf();
    const sub = await subAgent(w);
    await ask(sub.run, { hours: 3, reason: 'Look at the logs' });
    const [request] = await sessionRequests(sub);
    const path = `${api}/agents/${sub.agent}/ssh-request-setting`;

    expect((await h.api(w.user, 'GET', path)).json).toEqual({
      agentId: sub.agent,
      canAsk: true,
      optedOutAt: null,
      unavailable: null,
      withdrawnRequestIds: [],
    });
    const off = await h.api(w.user, 'PUT', path, { canAsk: false });
    expect(off.json).toMatchObject({
      canAsk: false,
      unavailable: null,
      withdrawnRequestIds: [request?.id],
    });
    expect(off.json.optedOutAt).not.toBeNull();
    expect((await sessionRequests(sub))[0]).toMatchObject({
      status: 'withdrawn',
      decisionNote: 'the owner switched off asking for SSH access for your agent',
    });
    expect((await decide(w.user, request?.id as number, 'approve')).status).toBe(409);
    expect(
      (await events(w.user, [sub.agent])).find(({ eventKind }) => eventKind === 'withdrawn'),
    ).toMatchObject({ requestId: request?.id, agentId: sub.agent });
    expect(await toldOf(sub.sessionId, `Your SSH access request ${request?.id}`)).toContain(
      'was withdrawn',
    );
  });

  test("another agent's request stays when an agent's switch is turned off", async () => {
    const w = await ownerOf();
    const sub = await subAgent(w);
    const bystander = await subAgent(w);
    await ask(bystander.run, { hours: 3, reason: 'Look at the disk' });
    const off = await h.api(w.user, 'PUT', `${api}/agents/${sub.agent}/ssh-request-setting`, {
      canAsk: false,
    });
    expect(off.json.withdrawnRequestIds).toEqual([]);
    expect((await sessionRequests(bystander))[0]?.status).toBe('pending');
  });

  test('the Undo restores a withdrawn request once, and only while asking is on', async () => {
    const w = await ownerOf();
    const sub = await subAgent(w);
    await ask(sub.run, { hours: 3, reason: 'Look at the logs' });
    const [request] = await sessionRequests(sub);
    const path = `${api}/agents/${sub.agent}/ssh-request-setting`;
    await h.api(w.user, 'PUT', path, { canAsk: false });

    // asking is still off: nothing is restored
    const early = await h.api(w.user, 'POST', `${api}/library-changes/${request?.id}/restore`);
    expect([early.status, early.json.error]).toEqual([
      409,
      expect.stringContaining('The owner switched off asking for SSH access for this agent'),
    ]);
    const on = await h.api(w.user, 'PUT', path, { canAsk: true });
    expect(on.json).toMatchObject({ canAsk: true, optedOutAt: null, withdrawnRequestIds: [] });
    const restored = await h.api(w.user, 'POST', `${api}/library-changes/${request?.id}/restore`);
    expect([
      restored.status,
      restored.json.status,
      restored.json.decidedAt,
      restored.json.decisionNote,
    ]).toEqual([200, 'pending', null, null]);
    expect(
      (await h.api(w.user, 'POST', `${api}/library-changes/${request?.id}/restore`)).status,
    ).toBe(409);
    expect((await decide(w.user, request?.id as number, 'approve')).status).toBe(200);
  });

  test('an Undo is refused over a newer request of the agent', async () => {
    const w = await ownerOf();
    const sub = await subAgent(w);
    await ask(sub.run, { hours: 3, reason: 'First' });
    const [first] = await sessionRequests(sub);
    const path = `${api}/agents/${sub.agent}/ssh-request-setting`;
    await h.api(w.user, 'PUT', path, { canAsk: false });
    await h.api(w.user, 'PUT', path, { canAsk: true });
    await ask(sub.run, { hours: 1, reason: 'Second' });
    const restore = await h.api(w.user, 'POST', `${api}/library-changes/${first?.id}/restore`);
    expect([restore.status, restore.json.error]).toEqual([
      409,
      expect.stringContaining('the agent has a newer request waiting'),
    ]);
  });

  // High tier. Bug caught: the user's SSH switch turned off with requests still waiting to be
  // approved, or its answer not naming the requests it withdrew (no Undo).
  test("turning the user's SSH switch off withdraws every waiting request, and the Undo restores them", async () => {
    const w = await world(true);
    const sub = await subAgent(w);
    await ask(sub.run, { hours: 3, reason: 'Look at the logs' });
    const chat = ask(w.run, { hours: 1, reason: 'Look at the disk' });
    const waiting = await filed(w);
    const [request] = await sessionRequests(sub);

    const off = await h.api(w.user, 'PATCH', `${api}/server-settings`, { sshEnabled: false });
    expect(off.json.withdrawnRequestIds.toSorted()).toEqual([request?.id, waiting.id].toSorted());
    expect(textOf(await chat)).toContain('was withdrawn because the owner switched SSH off');
    expect((await sessionRequests(sub))[0]?.status).toBe('withdrawn');
    expect(
      (await h.api(w.user, 'PATCH', `${api}/server-settings`, { sshEnabled: false })).json
        .withdrawnRequestIds,
    ).toEqual([]);

    // asking cannot come back while SSH is off
    expect(
      (await h.api(w.user, 'POST', `${api}/library-changes/${request?.id}/restore`)).status,
    ).toBe(409);
    await switchSsh(w.user, true);
    const restored = await h.api(w.user, 'POST', `${api}/library-changes/${request?.id}/restore`);
    expect(restored.json.status).toBe('pending');
    expect(await inboxIds(w.user)).toContain(request?.id as number);
  });
});

describe('who may', () => {
  // High tier (authorization). Bug caught: another user reading or switching an agent's setting,
  // reading a session's requests, restoring or deciding a request; a stranger's agent answering
  // differently from a missing one.
  test("another user's agent, session and request answer 404 as missing ones do", async () => {
    const w = await ownerOf();
    const sub = await subAgent(w);
    await ask(sub.run, { hours: 3, reason: 'Look at the logs' });
    const [request] = await sessionRequests(sub);
    const stranger = await h.newUser();
    const missing = 999_999_999;
    const path = (agent: number): string => `${api}/agents/${agent}/ssh-request-setting`;
    for (const [method, target, body] of [
      ['GET', path(sub.agent), undefined],
      ['PUT', path(sub.agent), { canAsk: false }],
      ['GET', `${api}/sessions/${sub.sessionId}/ssh-access-requests`, undefined],
      ['POST', `${api}/library-changes/${request?.id}/restore`, undefined],
      ['POST', `${api}/library-changes/${request?.id}/approve`, undefined],
    ] as const) {
      const response = await h.api(stranger, method, target, body);
      expect([method, target, response.status]).toEqual([method, target, 404]);
    }
    expect((await h.api(stranger, 'GET', path(missing))).json).toEqual(
      (await h.api(stranger, 'GET', path(sub.agent))).json,
    );
    expect((await h.api(w.user, 'GET', `${api}/library-changes/${request?.id}`)).json.status).toBe(
      'pending',
    );
    expect((await h.api(w.user, 'PUT', path(sub.agent), { canAsk: 'no' })).status).toBe(400);
  });

  // High tier. Bug caught: an agent that can name the tool in a tool list (and so give itself, or
  // another agent, a way around the owner's switch), or a description that names the owner's Library
  // rules or leaves out what the call does.
  test('no tool list can name the tool, and its description names no Library rule', async () => {
    const w = await world();
    const body = (await h.api(w.user, 'GET', `${api}/agents/${w.agent}`)).json;
    const base = {
      name: body.name,
      definition: body.definition,
      defaultModel: body.defaultModel,
      defaultEffort: body.defaultEffort,
      roleIds: [],
      ruleIds: [],
      runbookIds: [],
      projectIds: [],
      excludedRuleIds: [],
      excludedRunbookIds: [],
    };
    for (const name of ['mcp__hub__ssh_access_request', 'ssh_access_request']) {
      const saved = await h.api(w.user, 'PUT', `${api}/agents/${w.agent}`, {
        ...base,
        tools: ['Read', name],
      });
      expect(saved.status).toBe(400);
      expect(saved.json.issues[0].message).toContain('cannot be in a tool list');
      // write_agent's proposals are parsed by these two schemas (library/changeKinds.ts)
      expect(v.safeParse(AgentInputSchema, { ...base, tools: [name] }).success).toBe(false);
      expect(v.safeParse(AgentUpdateSchema, { ...base, tools: [name] }).success).toBe(false);
    }
    const description = requestTool(w.run)?.description ?? '';
    expect(description).toContain('Nothing is granted until the owner approves');
    expect(description).toContain('submitted as request N');
    expect(description).toContain('minutes for the owner');
    expect(description).not.toMatch(/library|\brules?\b|runbook/i);
  });
});

describe('a request until a card or plan', () => {
  const newCard = async (user: number): Promise<{ id: number; version: number }> => {
    const made = await h.api(user, 'POST', `${api}/tasks`, { title: 'Fix the login' });
    expect(made.status).toBe(200);
    return { id: made.json.id as number, version: made.json.version as number };
  };

  const closeCard = async (user: number, card: { id: number; version: number }, to: string) => {
    const moved = await h.api(user, 'POST', `${api}/tasks/${card.id}/move`, {
      version: card.version,
      to,
    });
    expect(moved.status).toBe(200);
  };

  // High tier (authorization). Bug caught: an approval that writes a plain layer (hours or no limit)
  // instead of the card the request asked until, or one that shows the owner different words than it
  // writes; a layer that outlives its card; a stored request that loses its `until`.
  test('approving a request until a card writes a layer until that card, which ends with the card', async () => {
    const sub = await subAgent(await ownerOf());
    const card = await newCard(sub.user);
    await ask(sub.run, {
      until: { kind: 'task', taskId: card.id },
      level: 'observe',
      reason: 'Watch the logs while I fix the login',
    });
    const [request] = await sessionRequests(sub);
    expect(request).toMatchObject({
      status: 'pending',
      proposed: {
        until: { kind: 'task', taskId: card.id },
        hours: null,
        level: 'observe',
        name: `SSH observe access until card #${card.id} "Fix the login" is done or cancelled`,
      },
    });

    const approved = await decide(sub.user, request?.id as number, 'approve');
    expect([approved.status, approved.json.status]).toEqual([200, 'approved']);
    const layer = (await access(sub)).layer;
    expect(layer).toMatchObject({
      id: approved.json.targetId,
      level: 'observe',
      expiresAt: null,
      until: { kind: 'task', taskId: card.id },
    });
    const { effectiveAccess } = await import('../modules/hostAccess/sshAccess');
    expect((await effectiveAccess(sub.user, sub.agent))?.kind).toBe('layer');

    await closeCard(sub.user, card, 'cancelled');
    expect(await effectiveAccess(sub.user, sub.agent)).toBeNull();
    expect((await access(sub)).layer).toBeNull();
  });

  // High tier (authorization). Bug caught: a request that names another user's card or one that does
  // not exist (filed, so the owner is asked to approve it, and a stranger's board ends the access);
  // both until and hours, or neither, taken.
  test("another user's card, a missing one, and a doubled or missing timer ask nothing", async () => {
    const sub = await subAgent(await ownerOf());
    const strangers = await newCard(await h.newUser());
    for (const input of [
      { until: { kind: 'task', taskId: strangers.id } },
      { until: { kind: 'task', taskId: 999_999_999 } },
      { until: { kind: 'plan', planId: 999_999_999 } },
      { until: { kind: 'none' }, hours: 2 },
      {},
    ]) {
      const result = await ask(sub.run, { ...input, reason: 'because' });
      expect(result.isError).toBe(true);
    }
    expect(await sessionRequests(sub)).toEqual([]);
  });

  // High tier (authorization). Bug caught: an approval of a request whose card finished since it was
  // asked, which writes a layer that has ended already (or that a later reopen could revive); a
  // refusal that leaves the request undecidable.
  test('approval checks the card again: a card finished meanwhile refuses it and the request stays pending', async () => {
    const sub = await subAgent(await ownerOf());
    const card = await newCard(sub.user);
    await ask(sub.run, { until: { kind: 'task', taskId: card.id }, reason: 'Fix the login' });
    const [request] = await sessionRequests(sub);
    await closeCard(sub.user, card, 'cancelled');

    const refused = await decide(sub.user, request?.id as number, 'approve');
    expect(refused.status).toBe(409);
    expect(refused.json.error).toContain(`card #${card.id} is already cancelled`);
    expect((await sessionRequests(sub))[0]).toMatchObject({ status: 'pending', stale: true });
    expect((await access(sub)).layer).toBeNull();
  });
});

describe("the owner's decision on what was asked", () => {
  const newCard = async (
    user: number,
    title = 'Fix the login',
  ): Promise<{ id: number; version: number }> => {
    const made = await h.api(user, 'POST', `${api}/tasks`, { title });
    expect(made.status).toBe(200);
    return { id: made.json.id as number, version: made.json.version as number };
  };

  const layerOf = async (w: { user: number; agent: number }) =>
    (await h.api(w.user, 'GET', `${api}/agents/${w.agent}/ssh-access`)).json.layer as {
      id: number;
      level: string;
      expiresAt: string | null;
      until: { kind: string; hours?: number; taskId?: number };
    } | null;

  // High tier (authorization). Bug caught: an approval with no body that grants anything but what
  // was asked (a body made required, or the layer, the message or the log taking another time), or
  // that tells the agent it was changed; a card-timed ask logged or told as "no time limit".
  test('approving with no body grants exactly what was asked, and says nothing was changed', async () => {
    const sub = await subAgent(await ownerOf());
    const card = await newCard(sub.user);
    await ask(sub.run, {
      until: { kind: 'task', taskId: card.id },
      level: 'observe',
      reason: 'Watch the logs while I fix the login',
    });
    const [request] = await sessionRequests(sub);
    const approved = await decide(sub.user, request?.id as number, 'approve');
    expect([approved.status, approved.json.status]).toEqual([200, 'approved']);
    expect(approved.json.proposed.grantedUntil).toBeUndefined();

    expect(await layerOf(sub)).toMatchObject({
      level: 'observe',
      until: { kind: 'task', taskId: card.id },
    });
    const told = await toldOf(sub.sessionId, `Your SSH access request ${request?.id}`);
    expect(told).toContain(
      `was approved by the owner: you have SSH access until card #${card.id} is done or cancelled`,
    );
    expect(told).not.toContain('with a change');
    expect(await events(sub.user, [sub.agent])).toMatchObject([
      {
        eventKind: 'requested',
        accessUntil: { kind: 'task', taskId: card.id },
        accessLevel: 'observe',
        accessHours: null,
      },
      {
        eventKind: 'approved',
        accessUntil: { kind: 'task', taskId: card.id },
        accessLevel: 'observe',
        accessAskedUntil: null,
        grantId: (await layerOf(sub))?.id,
      },
    ]);
  });

  // High tier (authorization). Bug caught: an edited `until` that is ignored (the layer gets what was
  // asked), applied to the layer but not told to the agent or the log, or that overwrites what the
  // agent asked for so the owner and the log cannot show the change; an edit to a card that does not
  // write the card's layer.
  test('approving with edited hours writes the edited layer and tells the agent what changed', async () => {
    const sub = await subAgent(await ownerOf());
    await ask(sub.run, { hours: 8, level: 'admin', reason: 'Migrate the database' });
    const [request] = await sessionRequests(sub);
    const approved = await decide(sub.user, request?.id as number, 'approve', {
      until: { kind: 'hours', hours: 2 },
    });
    expect([approved.status, approved.json.status]).toEqual([200, 'approved']);
    expect(approved.json.proposed).toMatchObject({
      until: { kind: 'hours', hours: 8 },
      grantedUntil: { kind: 'hours', hours: 2 },
    });

    const layer = await layerOf(sub);
    expect(layer).toMatchObject({ id: approved.json.targetId, until: { kind: 'hours', hours: 2 } });
    expect(Math.abs(Date.parse(layer?.expiresAt ?? '') - Date.now() - 2 * 3_600_000)).toBeLessThan(
      120_000,
    );

    const told = await toldOf(sub.sessionId, `Your SSH access request ${request?.id}`);
    expect(told).toContain(
      `was approved by the owner with a change: you asked for access for 8 hours, and the owner gave you SSH access until ${layer?.expiresAt} instead`,
    );
    expect(await events(sub.user, [sub.agent])).toMatchObject([
      { eventKind: 'requested', accessHours: 8, accessUntil: { kind: 'hours', hours: 8 } },
      {
        eventKind: 'approved',
        accessHours: 2,
        accessUntil: { kind: 'hours', hours: 2 },
        accessAskedUntil: { kind: 'hours', hours: 8 },
        grantId: layer?.id,
      },
    ]);
  });

  test('approving a request for hours with an edit to a card writes a layer until that card', async () => {
    const sub = await subAgent(await ownerOf());
    const card = await newCard(sub.user);
    await ask(sub.run, { hours: 8, reason: 'Fix the login' });
    const [request] = await sessionRequests(sub);
    const approved = await decide(sub.user, request?.id as number, 'approve', {
      until: { kind: 'task', taskId: card.id },
    });
    expect(approved.status).toBe(200);
    expect(await layerOf(sub)).toMatchObject({
      expiresAt: null,
      until: { kind: 'task', taskId: card.id },
    });
    const told = await toldOf(sub.sessionId, `Your SSH access request ${request?.id}`);
    expect(told).toContain(
      `you asked for access for 8 hours, and the owner gave you SSH access until card #${card.id} is done or cancelled`,
    );
  });

  // High tier (authorization). Bug caught: an owner who can tie an agent's access to another user's
  // card (the other's board ends it), or to a card that does not exist or has finished, through the
  // edit that the request itself could not name; a refused edit that decides the request anyway.
  test("an edited until naming another user's card answers 404 and decides nothing", async () => {
    const sub = await subAgent(await ownerOf());
    await ask(sub.run, { hours: 4, reason: 'Check the disk' });
    const [request] = await sessionRequests(sub);
    const strangers = await newCard(await h.newUser(), "Someone else's");

    for (const until of [
      { kind: 'task', taskId: strangers.id },
      { kind: 'task', taskId: 999_999_999 },
      { kind: 'plan', planId: 999_999_999 },
    ]) {
      expect((await decide(sub.user, request?.id as number, 'approve', { until })).status).toBe(
        404,
      );
    }
    expect((await sessionRequests(sub))[0]).toMatchObject({ status: 'pending' });
    expect(await layerOf(sub)).toBeNull();

    // then as asked: the failed edits left nothing behind
    const approved = await decide(sub.user, request?.id as number, 'approve');
    expect(approved.status).toBe(200);
    expect(approved.json.proposed.grantedUntil).toBeUndefined();
    expect(await layerOf(sub)).toMatchObject({ until: { kind: 'hours', hours: 4 } });
  });

  // High tier (untrusted input). Bug caught: an edit naming a card that has finished (a layer that
  // ended at once), a malformed edit taken as a different time, or an unknown key ignored.
  test('an edit to a finished card answers 409 and a malformed edit 400, each leaving the request pending', async () => {
    const sub = await subAgent(await ownerOf());
    await ask(sub.run, { hours: 4, reason: 'Check the disk' });
    const [request] = await sessionRequests(sub);
    const card = await newCard(sub.user);
    expect(
      (
        await h.api(sub.user, 'POST', `${api}/tasks/${card.id}/move`, {
          version: card.version,
          to: 'cancelled',
        })
      ).status,
    ).toBe(200);
    const finished = await decide(sub.user, request?.id as number, 'approve', {
      until: { kind: 'task', taskId: card.id },
    });
    expect(finished.status).toBe(409);
    expect(finished.json.error).toContain(`card #${card.id} is already cancelled`);

    for (const body of [
      { until: { kind: 'hours', hours: 0 } },
      { until: { kind: 'hours', hours: 721 } },
      { until: { kind: 'days', days: 2 } },
      { hours: 2 },
    ]) {
      expect((await decide(sub.user, request?.id as number, 'approve', body)).status).toBe(400);
    }
    expect((await sessionRequests(sub))[0]).toMatchObject({ status: 'pending' });
    expect(await layerOf(sub)).toBeNull();
  });

  // High tier. Bug caught: the owner's correction note changed on the way to an agent that is not
  // waiting (cut at a line break, quoted, re-wrapped, or dropped), so the agent cannot re-request as
  // corrected or does not see that it must not ask again.
  test("a rejection's note reaches the agent as a hub message word for word", async () => {
    const sub = await subAgent(await ownerOf());
    await ask(sub.run, { hours: 8, reason: 'Migrate the database' });
    const [request] = await sessionRequests(sub);
    const note = 'Ask for 2 hours, "observe" only.\nThe admin level is not needed — see card #12.';
    const rejected = await decide(sub.user, request?.id as number, 'reject', { note });
    expect([rejected.status, rejected.json.status, rejected.json.decisionNote]).toEqual([
      200,
      'rejected',
      note,
    ]);
    const told = await toldOf(sub.sessionId, `Your SSH access request ${request?.id}`);
    expect(told).toContain(`The user's note:\n${note}`);
    expect(told).toContain('was rejected by the owner; nothing was granted');
    expect(await layerOf(sub)).toBeNull();
  });

  // High tier (the owner decides on what is shown). Bug caught: a request card or Inbox row that
  // reads a card- or plan-timed grant, or the level, as "no limit" because the snapshot of what the
  // agent holds carries only kind and end time; a snapshot taken from the wrong row.
  test('the standing access a request shows carries its until and level, before and after the decision', async () => {
    const sub = await subAgent(await ownerOf());
    const card = await newCard(sub.user);
    expect(
      (
        await h.api(sub.user, 'PUT', `${api}/agents/${sub.agent}/ssh-access`, {
          until: { kind: 'none' },
          level: 'observe',
        })
      ).status,
    ).toBe(200);
    await ask(sub.run, { until: { kind: 'task', taskId: card.id }, reason: 'Fix the login' });
    const [first] = await sessionRequests(sub);
    const onlyBase = { kind: 'base', expiresAt: null, until: { kind: 'none' }, level: 'observe' };
    expect(first?.current).toEqual({ effective: onlyBase, base: onlyBase });
    expect((await decide(sub.user, first?.id as number, 'approve')).status).toBe(200);

    // a second request is made over the card-timed layer, which is the effective access
    await ask(sub.run, { hours: 3, level: 'admin', reason: 'Prune the build cache' });
    const second = (await sessionRequests(sub))[1];
    expect(second?.current).toEqual({
      effective: {
        kind: 'layer',
        expiresAt: null,
        until: { kind: 'task', taskId: card.id },
        level: 'admin',
      },
      base: onlyBase,
    });
    // the same standing is kept in the request, for the decision card read later
    const stored = await h.api(sub.user, 'GET', `${api}/library-changes/${second?.id}`);
    expect(stored.json.proposed.atRequest).toEqual(second?.current);

    const noAccess = await subAgent(await ownerOf());
    await ask(noAccess.run, { hours: 1, reason: 'Look' });
    expect((await sessionRequests(noAccess))[0]?.current).toEqual({
      effective: { kind: null, expiresAt: null, until: null, level: null },
      base: { kind: null, expiresAt: null, until: null, level: null },
    });
  });
});
