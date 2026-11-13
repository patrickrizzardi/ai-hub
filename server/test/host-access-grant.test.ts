import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { hubAdminOnlyTools } from '../../shared/validation/Claude';
import type { ToolText } from '../modules/claude/tools/contract';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * Who may be given the host access tools (hostAccess/, shared/validation/Claude.ts hubAdminOnlyTools)
 * through the real app and database: the hub admin named by HUB_ADMIN_USER_ID and no one else, since
 * sign-up is open and every user owns agents. High tier (authorization); one test per way a host
 * tool could reach an agent: the call check (R1), a library change at propose (R2, R3) and at
 * approval (R4), the agent save and the catalog (R5). Run with the compose stack up: see harness.ts.
 */

let h: Harness;

beforeAll(async () => {
  h = await startHarness({
    measureTokens: async (texts) => Promise.resolve(texts.map((text) => text.length)),
    measureToolTokens: async (tools) => Promise.resolve(tools.length),
    measureHubToolTokens: async () => Promise.resolve(1),
  });
});

afterAll(async () => {
  await h.stop();
});

afterEach(() => {
  delete process.env['HUB_ADMIN_USER_ID'];
});

const OBSERVE = 'mcp__hub__host_observe';
const RUN = 'mcp__hub__host_admin_run';

const agentBody = (name: string, tools: Array<string>) => ({
  name,
  definition: `You are ${name}.`,
  defaultModel: 'haiku',
  defaultEffort: 'low',
  tools,
  ruleIds: [],
  runbookIds: [],
  roleIds: [],
  excludedRuleIds: [],
  excludedRunbookIds: [],
  projectIds: [],
});

// A hub with this user as its admin, and another user who signed up.
const world = async (): Promise<{ admin: number; other: number }> => {
  const [admin, other] = await Promise.all([h.newUser(), h.newUser()]);
  process.env['HUB_ADMIN_USER_ID'] = String(admin);
  return { admin, other };
};

// A session row of the agent, which a library change's proposer must be (libraryChanges_session_fkey).
const newSession = async (userId: number, agentId: number): Promise<string> => {
  const { default: Session } = await import('../database/models/Session');
  const sessionId = crypto.randomUUID();
  await Session.create({ id: sessionId, accountId: await h.newAccount(userId), userId, agentId });
  return sessionId;
};

const caller = async (userId: number, agentId: number) => ({
  userId,
  agentId,
  sessionId: crypto.randomUUID(),
});

const hostAccessCall = async (
  userId: number,
  agentId: number,
  tool: (typeof hubAdminOnlyTools)[number],
): Promise<string> => {
  const { hostAccessOps } = await import('../modules/sessions/hubHostAccess');
  return hostAccessOps(await caller(userId, agentId))
    .hostAccess(tool)
    .then(
      () => 'ran',
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
};

const pendingCount = async (userId: number): Promise<number> => {
  const { default: LibraryChange } = await import('../database/models/LibraryChange');
  return LibraryChange.count({ where: { userId, status: 'pending' } });
};

describe('a host tool call (R1)', () => {
  // High tier (authorization). Bug caught: a host tool answering for an agent that was never given
  // it, for a non-admin user's agent that has the name in its list, or after the admin unticked it
  // mid-run (the grant fixed when the run began); a refusal that does not say which.
  test.each(hubAdminOnlyTools)('%s is refused without the grant and runs nothing', async (tool) => {
    const { admin, other } = await world();
    const ungranted = await h.newAgent(admin, { name: 'Ungranted', tools: ['Read'] });
    const foreign = await h.newAgent(other, { name: 'Foreign', tools: ['Read', tool] });
    const granted = await h.newAgent(admin, { name: 'Granted', tools: ['Read', tool] });
    const short = tool.replace('mcp__hub__', '');

    expect(await hostAccessCall(admin, ungranted, tool)).toBe(
      `${short} is no longer attached to your agent, so it runs nothing. The owner can attach it again on your Tools tab.`,
    );
    expect(await hostAccessCall(other, foreign, tool)).toBe(
      `${short} is refused, so it runs nothing: host tools can be given only by the hub admin user.`,
    );
    // the grant the admin gave: past the check, the stub refuses as not built, and runs nothing
    expect(await hostAccessCall(admin, granted, tool)).toBe(
      `${short} is not built yet in this hub, so it ran nothing.`,
    );
    // unticked mid-run: the next call is refused
    const saved = await h.api(
      admin,
      'PUT',
      `/api/v1/agents/${granted}`,
      agentBody('Granted', ['Read']),
    );
    expect(saved.status).toBe(200);
    expect(await hostAccessCall(admin, granted, tool)).toContain('is no longer attached');
    // the setting taken away mid-run: the admin's own agent is refused, naming the setting
    const stillTicked = await h.newAgent(admin, { name: 'Ticked', tools: ['Read', tool] });
    delete process.env['HUB_ADMIN_USER_ID'];
    expect(await hostAccessCall(admin, stillTicked, tool)).toContain(
      'HUB_ADMIN_USER_ID is not set',
    );
  });

  // High tier. Bug caught: the stub registered to a tool name the model sees but a handler that
  // panics, or an answer that is not a refusal the agent can read.
  test('the registered handler answers a refusal as text, never a throw', async () => {
    const { admin } = await world();
    const agent = await h.newAgent(admin, { name: 'Host', tools: ['Read', OBSERVE] });
    const { hubToolsFor } = await import('../modules/claude/tools');
    const { hostAccessOps } = await import('../modules/sessions/hubHostAccess');
    const ops = hostAccessOps(await caller(admin, agent));
    const set = hubToolsFor([OBSERVE], ops as never, { toolTimeoutMs: 1000, waitMs: 1000 });
    const answer = (await set.tools[0]?.handler({}, { signal: new AbortController().signal })) as
      ToolText | undefined;
    expect(answer?.isError).toBe(true);
    expect(answer?.content[0]?.text).toBe(
      'Host access refused: host_observe is not built yet in this hub, so it ran nothing.',
    );
  });
});

describe('write_agent proposals (R2, R3, R4)', () => {
  const propose = async (
    userId: number,
    agentId: number,
    targetId: number | null,
    fields: Record<string, unknown>,
  ) => {
    const { proposeChange } = await import('../modules/library/changes');
    return proposeChange({ userId, agentId, sessionId: await newSession(userId, agentId) }, {
      kind: 'agent',
      targetId,
      reason: 'a reason',
      fields,
    } as never);
  };

  const whyRefused = async (work: () => Promise<unknown>): Promise<string> => {
    try {
      await work();
      return 'accepted';
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  };

  const HUB_ADMIN_ONLY =
    "granted by the hub admin on the agent's Tools tab only. Leave them out of the tools you propose.";

  // High tier (authorization). Bug caught: a create proposal naming a host tool stored as a pending
  // request, for the admin's agent as for anyone's, so the Inbox offers the owner a one-click grant
  // the Tools tab is meant to be the only door for.
  test('a create adding a host tool is refused at propose and stores no request (R2)', async () => {
    const { admin, other } = await world();
    const proposers = [
      [admin, await h.newAgent(admin, { name: 'Boss', tools: ['mcp__hub__write_agent'] })],
      [other, await h.newAgent(other, { name: 'Peer', tools: ['mcp__hub__write_agent'] })],
    ] as const;
    for (const [user, agent] of proposers) {
      const message = await whyRefused(async () =>
        propose(user, agent, null, {
          ...agentBody('Newcomer', ['Read', RUN]),
          description: null,
        }),
      );
      expect(message).toBe(
        `tools: ${RUN} cannot be added by a request: host tools are ${HUB_ADMIN_ONLY}`,
      );
      expect(await pendingCount(user)).toBe(0);
    }
  });

  // High tier. Bug caught: an update adding a host tool accepted; an update that keeps a host tool
  // the agent already holds (the admin gave it on the Tools tab) refused, which would stop the agent
  // improving its own prompt; a removal refused.
  test('an update adding a host tool is refused, one keeping or removing it is accepted (R3)', async () => {
    const { admin } = await world();
    const proposer = await h.newAgent(admin, { name: 'Boss', tools: ['mcp__hub__write_agent'] });
    const plain = await h.newAgent(admin, { name: 'Plain', tools: ['Read'] });
    const holder = await h.newAgent(admin, { name: 'Holder', tools: ['Read', OBSERVE] });

    expect(
      await whyRefused(async () => propose(admin, proposer, plain, { tools: ['Read', OBSERVE] })),
    ).toBe(`tools: ${OBSERVE} cannot be added by a request: host tools are ${HUB_ADMIN_ONLY}`);
    expect(await pendingCount(admin)).toBe(0);

    const kept = await propose(admin, proposer, holder, {
      tools: ['Read', OBSERVE, 'Write'],
      definition: 'A new prompt.',
    });
    expect(kept.entry.status).toBe('pending');
    const removed = await propose(admin, proposer, holder, { tools: ['Read'] });
    expect(removed.entry.status).toBe('pending');
    expect(await pendingCount(admin)).toBe(1);
  });

  // High tier. Bug caught: a request pending from before the rule (inserted directly, as an older
  // hub stored it) approved because the rule ran only at propose; a refused approval that applies
  // the tool anyway, drops the request, or leaves the agent changed.
  test('a pending request adding a host tool is refused at approval and stays pending (R4)', async () => {
    const { admin } = await world();
    const proposer = await h.newAgent(admin, { name: 'Boss', tools: ['mcp__hub__write_agent'] });
    const plain = await h.newAgent(admin, { name: 'Plain', tools: ['Read'] });
    const { default: LibraryChange } = await import('../database/models/LibraryChange');
    const { specs } = await import('../modules/library/changeKinds');
    const { approveChange } = await import('../modules/library/changes');
    const base = await specs.agent.current(admin, plain, undefined, false);
    if (base === null) throw new Error('the seeded agent is missing');
    const request = async (proposed: object, targetId: number | null, from: typeof base | null) =>
      LibraryChange.create({
        userId: admin,
        proposerSessionId: await newSession(admin, proposer),
        proposerAgentId: proposer,
        kind: 'agent',
        operation: targetId === null ? 'create' : 'update',
        targetId,
        base: from,
        proposed: proposed as never,
        changedFields: ['tools'],
        reason: 'from before',
      });
    const update = await request({ ...base, tools: ['Read', OBSERVE] }, plain, base);
    const create = await request({ ...base, name: 'Born with it', tools: [RUN] }, null, null);

    for (const pending of [update, create]) {
      const message = await whyRefused(async () => approveChange(admin, pending.id));
      expect(message).toBe(
        `Change ${pending.id} was not applied: tools: ${pending.operation === 'update' ? OBSERVE : RUN} cannot be added by a request: host tools are ${HUB_ADMIN_ONLY} It stays pending: reject it, and the agent can propose again.`,
      );
      expect((await LibraryChange.findByPk(pending.id))?.status).toBe('pending');
    }
    const { default: Agent } = await import('../database/models/Agent');
    expect((await Agent.findByPk(plain))?.tools).toEqual(['Read']);
    expect(await Agent.count({ where: { userId: admin, name: 'Born with it' } })).toBe(0);
  });
});

describe('saving a host tool on an agent, and the catalog (R5)', () => {
  // High tier (authorization). Bug caught: a non-admin user saving a host tool through the agent
  // endpoints, create, update or bulk, and so holding a tool that runs on the host; the admin
  // refused; an unset setting treated as "everyone" or refused with a reason that does not name it.
  test('only the hub admin saves a host tool, by create, update and bulk edit', async () => {
    const { admin, other } = await world();
    const mine = await h.newAgent(other, { name: 'Mine', tools: ['Read'] });

    const refusals = [
      await h.api(other, 'POST', '/api/v1/agents', agentBody('New', ['Read', OBSERVE])),
      await h.api(other, 'PUT', `/api/v1/agents/${mine}`, agentBody('Mine', ['Read', RUN])),
      await h.api(other, 'PUT', '/api/v1/agents/bulk', {
        agentIds: [mine],
        changes: { tools: { add: [OBSERVE] } },
      }),
      await h.api(other, 'POST', '/api/v1/agents/bulk/preview', {
        agentIds: [mine],
        changes: { tools: { add: [OBSERVE] } },
      }),
    ];
    expect(refusals.map(({ status }) => status)).toEqual([409, 409, 409, 409]);
    expect(refusals.map(({ json }) => JSON.stringify(json))).toEqual([
      expect.stringContaining('host tools can be given only by the hub admin user'),
      expect.stringContaining('host tools can be given only by the hub admin user'),
      expect.stringContaining('host tools can be given only by the hub admin user'),
      expect.stringContaining('host tools can be given only by the hub admin user'),
    ]);
    const stored = await h.api(other, 'GET', `/api/v1/agents/${mine}`);
    expect(stored.json.tools).toEqual(['Read']);
    expect((await h.api(other, 'GET', '/api/v1/agents')).json).toHaveLength(1);

    // the hub admin may
    const made = await h.api(admin, 'POST', '/api/v1/agents', agentBody('Host', ['Read', OBSERVE]));
    expect(made.status).toBe(201);
    const granted = await h.api(admin, 'GET', `/api/v1/agents/${made.json.id}`);
    expect(granted.json.tools).toEqual(['Read', OBSERVE]);
    expect(granted.json.grantedHubTools).toContain(OBSERVE);

    // with no admin set, no one may, the admin included, and the reason names the setting
    delete process.env['HUB_ADMIN_USER_ID'];
    const none = await h.api(admin, 'PUT', `/api/v1/agents/${made.json.id}`, {
      ...agentBody('Host', ['Read', OBSERVE]),
    });
    expect(none.status).toBe(409);
    expect(JSON.stringify(none.json)).toContain('HUB_ADMIN_USER_ID is not set');
    const after = await h.api(admin, 'GET', `/api/v1/agents/${made.json.id}`);
    expect(after.json.grantedHubTools).not.toContain(OBSERVE);
  });

  // High tier. Bug caught: a host tool already on a non-admin user's agent (stored before the rule,
  // or by a direct insert) granted anyway; the catalog offering the tools to everyone.
  test('a stored host tool is not granted to a non-admin, and the catalog hides it from them', async () => {
    const { admin, other } = await world();
    const foreign = await h.newAgent(other, { name: 'Foreign', tools: ['Read', OBSERVE] });
    const { grantedHubTools } = await import('../modules/org/reach');
    expect(await grantedHubTools(other, foreign)).not.toContain(OBSERVE);

    const catalogNames = async (userId: number): Promise<Array<string>> =>
      (await h.api(userId, 'GET', '/api/v1/tools')).json.groups.flatMap(
        (group: { tools: Array<{ name: string }> }) => group.tools.map(({ name }) => name),
      );
    expect(await catalogNames(other)).not.toContain(OBSERVE);
    expect((await catalogNames(other)).filter((name) => name.includes('host_'))).toEqual([]);
    expect((await catalogNames(admin)).filter((name) => name.includes('host_')).toSorted()).toEqual(
      [...hubAdminOnlyTools].toSorted(),
    );
    delete process.env['HUB_ADMIN_USER_ID'];
    expect((await catalogNames(admin)).filter((name) => name.includes('host_'))).toEqual([]);
  });
});
