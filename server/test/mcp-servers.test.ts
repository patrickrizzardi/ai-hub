import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import * as v from 'valibot';
import { McpServerViewSchema, McpTestResultSchema } from '../../shared/validation/McpServer';
import type { McpServerView } from '../../shared/validation/McpServer';
import type { ToolText } from '../modules/claude/tools/contract';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { FAKE_MCP_URL, startFakeMcpServer } from './fakeMcpServer';
import type { FakeMcpServer } from './fakeMcpServer';

/*
 * The remote MCP servers' routes (transport/http/mcpServers.ts, modules/mcp/servers.ts) through the
 * real HTTP layer and a real database, and the hub tools that attach them (write_agent
 * mcpServerIds, read_agent, read_tools). High tier (secrets, authorization, untrusted input): the
 * key is write-only and sealed as a secret nobody but its server may touch, another user's server
 * is a 404, and an approved change attaches the servers. The turn that uses them is
 * mcp-turn.test.ts's. Run with the compose stack up: see harness.ts.
 */

const KEY = `msy_test_${crypto.randomUUID().replaceAll('-', '')}`;
const OTHER_KEY = `msy_other_${crypto.randomUUID().replaceAll('-', '')}`;
const api = '/api/v1';

let harness: Harness;
let fake: FakeMcpServer;
let remote: typeof import('../modules/mcp/remoteClient');
let logged: Array<string> = [];

beforeAll(async () => {
  harness = await startHarness();
  fake = startFakeMcpServer(KEY);
  remote = await import('../modules/mcp/remoteClient');
  remote.useRemoteFetch(fake.fetchTo);
  for (const method of ['log', 'info', 'warn', 'error'] as const) {
    spyOn(console, method).mockImplementation((...parts: Array<unknown>) => {
      logged.push(parts.map(String).join(' '));
    });
  }
});

afterAll(async () => {
  remote.useRemoteFetch();
  await fake.stop();
  await harness.stop();
});

const view = (json: unknown): McpServerView => v.parse(McpServerViewSchema, json);

const addServer = async (
  user: number,
  fields: Record<string, unknown> = {},
): Promise<McpServerView> => {
  const created = await harness.api(user, 'POST', `${api}/mcp-servers`, {
    name: `srv_${crypto.randomUUID().slice(0, 8).replaceAll('-', '')}`.replace(
      /^srv_(\d)/,
      'srv_a$1',
    ),
    url: FAKE_MCP_URL,
    apiKey: KEY,
    ...fields,
  });
  expect(created.status).toBe(201);
  return view(created.json);
};

describe('an MCP server', () => {
  // High tier (secrets). Bug caught: a response, list, push or log line that carries the key or part
  // of it; a write that does not answer the full row; a key not sealed as a secret of its own kind.
  test('is created, listed, edited and deleted without the key ever coming back', async () => {
    logged = [];
    const user = await harness.newUser();
    const created = await addServer(user, { name: 'meshy' });
    expect(created).toEqual({
      id: created.id,
      name: 'meshy',
      url: FAKE_MCP_URL,
      ssh: null,
      database: null,
      hasKey: true,
      auth: 'key',
      oauthClientId: null,
      oauthClientSecretHeld: false,
      oauthExpiresAt: null,
      oauthRenewable: false,
      oauthSettings: null,
      oauthConnectResult: null,
      testedAt: null,
      testResult: null,
      agentIds: [],
    });
    const listed = await harness.api(user, 'GET', `${api}/mcp-servers`);
    expect(listed.json).toEqual([created]);

    const renamed = await harness.api(user, 'PATCH', `${api}/mcp-servers/${created.id}`, {
      name: 'meshy_ai',
    });
    expect(view(renamed.json)).toEqual({ ...created, name: 'meshy_ai' });
    const replaced = await harness.api(user, 'PATCH', `${api}/mcp-servers/${created.id}`, {
      apiKey: OTHER_KEY,
    });
    expect(view(replaced.json).hasKey).toBe(true);
    const removed = await harness.api(user, 'PATCH', `${api}/mcp-servers/${created.id}`, {
      apiKey: null,
    });
    expect(view(removed.json)).toEqual({
      ...created,
      name: 'meshy_ai',
      hasKey: false,
      auth: 'none',
    });

    const { default: Secret } = await import('../database/models/Secret');
    expect(await Secret.count({ where: { userId: user, kind: 'mcp' } })).toBe(0);
    const deleted = await harness.api(user, 'DELETE', `${api}/mcp-servers/${created.id}`);
    expect(deleted.status).toBe(204);
    expect((await harness.api(user, 'GET', `${api}/mcp-servers`)).json).toEqual([]);

    const said = [JSON.stringify(created), JSON.stringify(replaced.json), ...logged].join('\n');
    expect(said).not.toContain(KEY);
    expect(said).not.toContain(OTHER_KEY);
    expect(said).not.toContain(KEY.slice(0, 16));
  });

  // High tier (secrets). Bug caught: the key stored in plain text, or as a secret the generic
  // routes can rename, replace, delete or list, or one a turn's scrubbing misses.
  test('keeps its key as a sealed secret only its own routes can change, scrubbed from transcripts', async () => {
    const user = await harness.newUser();
    const created = await addServer(user);
    const { default: Secret } = await import('../database/models/Secret');
    const { default: McpServer } = await import('../database/models/McpServer');
    const row = await McpServer.findByPk(created.id);
    const secret = await Secret.findByPk(row?.secretId ?? 0);
    expect(secret?.kind).toBe('mcp');
    expect(JSON.stringify(secret?.toJSON())).not.toContain(KEY);

    const patched = await harness.api(user, 'PATCH', `${api}/secrets/${secret?.id}`, {
      name: 'taken over',
    });
    const deleted = await harness.api(user, 'DELETE', `${api}/secrets/${secret?.id}`);
    expect([patched.status, deleted.status]).toEqual([400, 409]);
    expect(patched.text).toContain('belongs to its server');
    expect(await Secret.count({ where: { id: secret?.id } })).toBe(1);
    const secrets = await harness.api(user, 'GET', `${api}/secrets`);
    expect(JSON.stringify(secrets.json)).not.toContain(KEY);
    expect((secrets.json as Array<{ kind: string }>).some(({ kind }) => kind === 'mcp')).toBe(
      false,
    );

    const { redactionEntries } = await import('../modules/secrets/redactionEntries');
    expect((await redactionEntries(user)).map(({ value }) => value)).toContain(KEY);
  });

  // High tier (untrusted input). Bug caught: a name or url the hub would connect to or prefix tools
  // with wrongly: the hub's own name, a name the CLI cannot split, plain http, a user:password url.
  test.each([
    ['the hub name', { name: 'hub' }],
    ['an upper case name', { name: 'Meshy' }],
    ['a double underscore', { name: 'mesh__y' }],
    ['a name starting with a digit', { name: '1meshy' }],
    ['plain http', { url: 'http://mcp.test.invalid/mcp' }],
    ['a user and password', { url: 'https://user:pass@mcp.test.invalid/mcp' }],
    ['no url', { url: undefined }],
  ])('refuses %s', async (_what, fields) => {
    const user = await harness.newUser();
    const refused = await harness.api(user, 'POST', `${api}/mcp-servers`, {
      name: 'meshy',
      url: FAKE_MCP_URL,
      ...fields,
    });
    expect(refused.status).toBe(400);
    expect(refused.text).not.toContain('pass@');
  });

  // High tier (data integrity). Bug caught: two servers of one name, which would share a tool prefix.
  // Bug caught: a hosted MCP server saved at the hub host's own loopback or the cloud metadata
  // address (SSRF the first Test or run then fires), by create or by edit.
  test('High: is refused at an address on the hub host itself, on create and on edit', async () => {
    const user = await harness.newUser();
    for (const url of [
      'https://127.0.0.1:8443/mcp',
      'https://localhost/mcp',
      'https://169.254.169.254/x',
    ]) {
      const refused = await harness.api(user, 'POST', `${api}/mcp-servers`, { name: 'inner', url });
      expect(refused.status).toBe(400);
      expect(refused.json).toMatchObject({ error: expect.stringContaining('refused') });
    }
    const created = await addServer(user, { name: 'lan' });
    const edited = await harness.api(user, 'PATCH', `${api}/mcp-servers/${created.id}`, {
      url: 'https://[::1]/mcp',
    });
    expect(edited.status).toBe(400);
    const lan = await harness.api(user, 'PATCH', `${api}/mcp-servers/${created.id}`, {
      url: 'https://192.168.1.20:8443/mcp',
    });
    expect(lan.status).toBe(200);
  });

  test('has a name no other server of its owner has, and another owner may reuse it', async () => {
    const [user, other] = [await harness.newUser(), await harness.newUser()];
    await addServer(user, { name: 'meshy' });
    const again = await harness.api(user, 'POST', `${api}/mcp-servers`, {
      name: 'meshy',
      url: FAKE_MCP_URL,
    });
    expect(again.status).toBe(409);
    expect(
      (await harness.api(other, 'POST', `${api}/mcp-servers`, { name: 'meshy', url: FAKE_MCP_URL }))
        .status,
    ).toBe(201);
  });

  // High tier (authorization). Bug caught: one user reading, changing, testing or deleting another's
  // server, or listing it.
  test("is another user's 404 on every route, and not in their list", async () => {
    const [user, other] = [await harness.newUser(), await harness.newUser()];
    const mine = await addServer(user);
    const attempts = [
      await harness.api(other, 'PATCH', `${api}/mcp-servers/${mine.id}`, { name: 'stolen' }),
      await harness.api(other, 'DELETE', `${api}/mcp-servers/${mine.id}`),
      await harness.api(other, 'POST', `${api}/mcp-servers/${mine.id}/test`),
    ];
    expect(attempts.map(({ status }) => status)).toEqual([404, 404, 404]);
    expect((await harness.api(other, 'GET', `${api}/mcp-servers`)).json).toEqual([]);
    expect(view((await harness.api(user, 'GET', `${api}/mcp-servers`)).json[0])).toEqual(mine);
  });

  // Medium tier. Bug caught: a Test that sends no key or the wrong header, stores nothing, or keeps a
  // result for a key since replaced.
  test('is tested with its key as a bearer token, and the stored test is cleared by a new key', async () => {
    const user = await harness.newUser();
    await harness.newAccount(user);
    const created = await addServer(user);
    const tested = await harness.api(user, 'POST', `${api}/mcp-servers/${created.id}/test`);
    expect(tested.status).toBe(200);
    expect(v.parse(McpTestResultSchema, tested.json)).toEqual({
      ok: true,
      tools: [
        { name: 'make_model', description: 'Makes a model from a prompt' },
        { name: 'broken', description: 'Always fails' },
      ],
      schemaTokens: 1,
    });
    expect(fake.authorizations.at(-1)).toBe(`Bearer ${KEY}`);
    const stored = view((await harness.api(user, 'GET', `${api}/mcp-servers`)).json[0]);
    expect(stored.testResult).toEqual(tested.json);
    expect(stored.testedAt).not.toBeNull();

    const wrong = await harness.api(user, 'PATCH', `${api}/mcp-servers/${created.id}`, {
      apiKey: OTHER_KEY,
    });
    expect(view(wrong.json)).toMatchObject({ testedAt: null, testResult: null });
    const refused = await harness.api(user, 'POST', `${api}/mcp-servers/${created.id}/test`);
    expect(refused.status).toBe(200);
    expect(refused.json.ok).toBe(false);
    expect(refused.json.tools).toEqual([]);
    expect(JSON.stringify(refused.json)).not.toContain(OTHER_KEY);
  });

  test("Medium: the remote MCP tool schemas every run is sent are counted in the agent's context breakdown from its last Test, not as free before one", async () => {
    const user = await harness.newUser();
    await harness.newAccount(user);
    const server = await addServer(user);
    const agentId = await harness.newAgent(user, { name: 'Counted', tools: ['Read'] });
    const attach = async (): Promise<{ kind: string; tokens: number | null }> => {
      const response = await harness.api(user, 'PUT', `${api}/agents/${agentId}`, {
        name: 'Counted',
        definition: 'You count.',
        defaultModel: 'haiku',
        defaultEffort: 'low',
        tools: ['Read'],
        ruleIds: [],
        runbookIds: [],
        roleIds: [],
        excludedRuleIds: [],
        excludedRunbookIds: [],
        projectIds: [],
        mcpServerIds: [server.id],
      });
      expect(response.status).toBe(200);
      const breakdown = (await harness.api(user, 'GET', `${api}/agents/${agentId}`)).json
        .contextBreakdown as { items: Array<{ kind: string; tokens: number | null }> };
      const item = breakdown.items.find(({ kind }) => kind === 'mcpTools');
      if (item === undefined) throw new Error('No mcpTools item in the breakdown');
      return item;
    };
    expect((await attach()).tokens).toBeNull();
    await harness.api(user, 'POST', `${api}/mcp-servers/${server.id}/test`);
    expect((await attach()).tokens).toBe(1);
  });

  // Medium tier. Bug caught: a server's push missing its attached agents, or an agent update that
  // accepts another user's server.
  test("is attached through the agent's update, and only the owner's own servers can be", async () => {
    const [user, other] = [await harness.newUser(), await harness.newUser()];
    const mine = await addServer(user);
    const theirs = await addServer(other);
    const agentId = await harness.newAgent(user, { name: 'Maker', tools: ['Read'] });
    const body = {
      name: 'Maker',
      definition: 'You make.',
      defaultModel: 'haiku',
      defaultEffort: 'low',
      tools: ['Read'],
      ruleIds: [],
      runbookIds: [],
      roleIds: [],
      excludedRuleIds: [],
      excludedRunbookIds: [],
      projectIds: [],
    };
    const socket = harness.connect(user);
    try {
      const attached = await harness.api(user, 'PUT', `${api}/agents/${agentId}`, {
        ...body,
        mcpServerIds: [mine.id],
      });
      expect(attached.status).toBe(200);
      expect(attached.json.mcpServerIds).toEqual([mine.id]);
      expect(view((await harness.api(user, 'GET', `${api}/mcp-servers`)).json[0]).agentIds).toEqual(
        [agentId],
      );
      // a client that leaves the list out keeps what is attached
      const kept = await harness.api(user, 'PUT', `${api}/agents/${agentId}`, body);
      expect(kept.json.mcpServerIds).toEqual([mine.id]);
      const refused = await harness.api(user, 'PUT', `${api}/agents/${agentId}`, {
        ...body,
        mcpServerIds: [theirs.id],
      });
      expect(refused.status).toBe(404);
      const detached = await harness.api(user, 'PUT', `${api}/agents/${agentId}`, {
        ...body,
        mcpServerIds: [],
      });
      expect(detached.json.mcpServerIds).toEqual([]);
      await until(() =>
        socket.received.some(
          (message) =>
            message.type === 'rowUpdated' &&
            message.kind === 'mcpServer' &&
            message.row.id === mine.id &&
            message.row.agentIds.length === 0,
        ),
      );
      expect(JSON.stringify(socket.received)).not.toContain(KEY);
    } finally {
      socket.close();
    }
  });
});

// Polls until the condition holds; a wait that runs out fails the test.
const until = async (condition: () => boolean): Promise<void> => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (condition()) return;
    await Bun.sleep(10);
  }
  throw new Error('The condition never held');
};

describe('the hub tools for MCP servers', () => {
  const textOf = (result: ToolText): string =>
    result.content.map((block) => ('text' in block ? block.text : '')).join('\n');

  // High tier (authorization, data integrity). Bug caught: write_agent's mcpServerIds not reaching the
  // stored change, an approval that attaches nothing, a server of another user accepted, the key in
  // anything an agent can read.
  test('write_agent proposes mcpServerIds, an approval attaches them, and read_agent and read_tools show them without the key', async () => {
    const [user, other] = [await harness.newUser(), await harness.newUser()];
    const server = await addServer(user, { name: 'meshy' });
    await harness.api(user, 'POST', `${api}/mcp-servers/${server.id}/test`);
    const theirs = await addServer(other);
    const tools = ['mcp__hub__write_agent', 'mcp__hub__read_agent', 'mcp__hub__read_tools'];
    const proposer = await harness.newAgent(user, { name: 'Proposer', tools });
    const target = await harness.newAgent(user, { name: 'Target', tools: ['Read'] });
    const { default: Session } = await import('../database/models/Session');
    const sessionId = crypto.randomUUID();
    await Session.create({
      id: sessionId,
      accountId: await harness.newAccount(user),
      userId: user,
      agentId: proposer,
      parentSessionId: null,
    });
    const caller = { userId: user, sessionId, agentId: proposer };
    const { libraryWriteOps } = await import('../modules/sessions/hubLibraryWrite');
    const { libraryOps } = await import('../modules/sessions/hubLibrary');
    const { writeAgentTool } = await import('../modules/claude/tools/writeLibrary');
    const { readAgentTool } = await import('../modules/claude/tools/readAgent');
    const { readToolsTool } = await import('../modules/claude/tools/readTools');
    const ops = { ...libraryOps(caller), ...libraryWriteOps(caller) };
    const run = async (made: { handler: unknown }, input: object): Promise<ToolText> =>
      (made.handler as (input: object, extra: object) => Promise<ToolText>)(input, {});

    const refused = await run(writeAgentTool(ops as never), {
      agentId: target,
      reason: 'it makes models',
      mcpServerIds: [theirs.id],
    });
    expect(textOf(refused)).toContain('No such MCP server');

    const proposed = await run(writeAgentTool(ops as never), {
      agentId: target,
      reason: 'it makes models',
      mcpServerIds: [server.id],
    });
    const changeId = Number(/change (\d+)/.exec(textOf(proposed))?.[1]);
    expect(textOf(proposed)).toStartWith('Submitted as change');
    expect(changeId).toBeGreaterThan(0);
    const { releaseHeldChange } = await import('../modules/library/ownChanges');
    await releaseHeldChange(caller, changeId);
    const waiting = await harness.api(user, 'GET', `${api}/library-changes/${changeId}`);
    expect(waiting.json.changedFields).toEqual(['mcpServerIds']);
    expect(waiting.json.proposed.mcpServerIds).toEqual([server.id]);
    expect(waiting.json.base.mcpServerIds).toEqual([]);

    const approved = await harness.api(user, 'POST', `${api}/library-changes/${changeId}/approve`);
    expect(approved.status).toBe(200);
    expect((await harness.api(user, 'GET', `${api}/agents/${target}`)).json.mcpServerIds).toEqual([
      server.id,
    ]);

    const read = textOf(await run(readAgentTool(ops as never), { agentId: target }));
    expect(read).toContain(`Remote MCP servers: meshy (mcpServerId ${server.id})`);
    const listed = textOf(await run(readToolsTool(ops as never), {}));
    expect(listed).toContain(
      `meshy (mcpServerId ${server.id}; ${FAKE_MCP_URL}): tools from the last test: make_model, broken`,
    );
    expect(listed).not.toContain(theirs.name);
    for (const text of [read, listed, JSON.stringify(approved.json)]) {
      expect(text).not.toContain(KEY);
    }
  });

  // High tier (data integrity). Bug caught: a request filed before agents had MCP servers failing to
  // read, or approving as if it set the list.
  test('reads a stored agent change that has no mcpServerIds as one with none', async () => {
    const { readableChangeFields } = await import('../../shared/validation/LibraryChange');
    expect(readableChangeFields({ tools: ['Read'], name: 'Old' }) as object).toEqual({
      mcpServerIds: [],
      tools: ['Read'],
      name: 'Old',
    });
    expect(readableChangeFields({ tools: ['Read'], mcpServerIds: [3] }) as object).toEqual({
      mcpServerIds: [3],
      tools: ['Read'],
    });
  });
});
