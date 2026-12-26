import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as sdk from '@anthropic-ai/claude-agent-sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import type { startTurn } from '../modules/claude/execute';
import type { SessionEvent } from '../../shared/validation/SessionEvent';
import { setEnv } from './envVars';
import { startScratchDatabase, TEST_CLAUDE_TOKEN } from './harness';
import type { ScratchDatabase } from './harness';
import { loadSshdFixtures } from './sshdFixtures';
import type { SshdFixtures } from './sshdFixtures';

/*
 * A work turn with a database entry attached (modules/mcp/database, mcp/turnServers.ts). The real
 * turn loop runs over a scratch hub database; the database is the project's own Postgres, reached
 * directly or through a real sshd as the bastion (sshdFixtures.ts, hostAccess/portForward.ts). Only
 * the SDK's `startup` is replaced, by a fake CLI that records the options it was started with. High
 * tier (secrets, authorization, untrusted input): what the agent is shown and can reach, that the
 * password is in nothing the agent's process is started with, and that a database or bastion that
 * cannot be reached is one failed call, never a failed turn.
 */

let db: ScratchDatabase;
let fixtures: SshdFixtures;
let run: typeof startTurn;
let restoreEnv = (): void => undefined;
let ownTemporaryFolder = '';
let userId = 0;
let serverId = 0;
let logged: Array<string> = [];

let started: Record<string, unknown> = {};
let whileOpen: (() => Promise<void>) | null = null;

const fakeStartup = async (args: { options: Record<string, unknown> }): Promise<unknown> => {
  started = args.options;
  return {
    close: () => undefined,
    query: () =>
      Object.assign(
        (async function* () {
          await whileOpen?.();
          yield { type: 'system', subtype: 'init', model: 'claude-sonnet-5-5' };
          yield {
            type: 'result',
            subtype: 'success',
            is_error: false,
            terminal_reason: 'completed',
            stop_reason: 'end_turn',
            result: 'done',
            duration_ms: 1,
            duration_api_ms: 1,
            num_turns: 1,
            total_cost_usd: 0.001,
            usage: {},
            modelUsage: {},
            permission_denials: [],
            uuid: crypto.randomUUID(),
            session_id: 'unused',
          };
        })(),
        { close: () => undefined, interrupt: async () => Promise.resolve() },
      ),
  };
};

// A server of the user's on the test sshd, with the key set, its host key confirmed and the SSH switch on.
const makeSshServer = async (
  user: number,
  key: string,
  sshUser: string,
): Promise<{ id: number; name: string }> => {
  const { createServer, setServerKey } = await import('../modules/hostAccess/servers');
  const { default: Server } = await import('../database/models/Server');
  const name = `box ${crypto.randomUUID()}`;
  const server = await createServer(user, {
    name,
    host: fixtures.target().address,
    port: fixtures.target().port,
    sshUser,
  });
  await setServerKey(user, server.id, { privateKey: key });
  await Server.update(
    { hostKey: fixtures.hostKey, hostKeyConfirmedAt: new Date() },
    { where: { id: server.id } },
  );
  return { id: server.id, name };
};

const setSwitch = async (sshEnabled: boolean): Promise<void> => {
  const { updateSshSettings } = await import('../modules/hostAccess/sshSwitch');
  await updateSshSettings(userId, { sshEnabled });
};

beforeAll(async () => {
  db = await startScratchDatabase();
  const { default: User } = await import('../database/models/User');
  const { createAccount } = await import('../modules/secrets/accounts');
  const user = await User.create({ email: 'tunnel@test.local', password: 'unused', name: 'T' });
  userId = user.id;
  // the address policy lets only the hub admin reach the loopback sshd
  ownTemporaryFolder = await mkdtemp(join(tmpdir(), 'tunnel-'));
  restoreEnv = setEnv({
    HUB_ADMIN_USER_ID: String(userId),
    HUB_SELF_ADDRESSES: '',
    TMPDIR: ownTemporaryFolder,
  });
  await createAccount(userId, { name: 'Claude', token: TEST_CLAUDE_TOKEN });
  await mock.module('@anthropic-ai/claude-agent-sdk', () => ({ ...sdk, startup: fakeStartup }));
  ({ startTurn: run } = await import('../modules/claude/execute'));
  for (const method of ['log', 'info', 'warn', 'error'] as const) {
    spyOn(console, method).mockImplementation((...parts: Array<unknown>) => {
      logged.push(parts.map(String).join(' '));
    });
  }
});

// its own hook, so the sshd's start has a time of its own
beforeAll(async () => {
  fixtures = await loadSshdFixtures();
});

beforeAll(async () => {
  serverId = (await makeSshServer(userId, fixtures.keys.admin, fixtures.users.admin)).id;
  await setSwitch(true);
});

afterAll(async () => {
  restoreEnv();
  const { closeAllServerConnections } = await import('../modules/hostAccess/serverConnector');
  await closeAllServerConnections();
  await db.stop();
  await rm(ownTemporaryFolder, { recursive: true, force: true });
});

const PASSWORD = Bun.env['DB_ADMIN_PASSWORD'] ?? '';
const postgresHost = Bun.env['POSTGRES_HOST'] ?? '127.0.0.1';
const postgresPort = Number(Bun.env['POSTGRES_PORT'] ?? 5432);
const bastionLoopbackHost = '127.0.0.1';

// An agent with a Postgres entry (direct, or through `bastionServerId`), and the options a work turn of it runs with.
const turnOptions = async (
  name: string,
  database: Record<string, unknown> = {},
): ReturnType<typeof import('../modules/sessions/runOptions').buildRunOptions> => {
  const { createMcpServer } = await import('../modules/mcp/servers');
  const { saveAgent, findAgent } = await import('../modules/library/agents');
  const { buildRunOptions } = await import('../modules/sessions/runOptions');
  const entry = await createMcpServer(userId, {
    name,
    database: {
      kind: 'postgres',
      host: postgresHost,
      port: postgresPort,
      name: 'postgres',
      username: Bun.env['DB_ADMIN_USER'] ?? '',
      password: PASSWORD,
      tls: false,
      ...database,
    },
  });
  const { id } = await saveAgent(userId, {
    name: `Analyst ${crypto.randomUUID()}`,
    definition: 'You analyse.',
    defaultModel: 'haiku',
    defaultEffort: 'low',
    tools: ['Read'],
    mcpServerIds: [entry.id],
  });
  return buildRunOptions(await findAgent(userId, id), '/workspaces/unused', 'mcp', {
    sessionId: crypto.randomUUID(),
    hubTools: null,
    lineContext: [],
    mode: 'work',
    rows: { runbooks: [], rules: [], notes: [] },
  });
};

const turn = async (
  options: Awaited<ReturnType<typeof turnOptions>>,
): Promise<Array<SessionEvent>> => {
  const events: Array<SessionEvent> = [];
  await run('analyse', { userId, id: crypto.randomUUID() }, options, {
    emit: (event) => events.push(event),
  }).done;
  return events;
};

// Runs `use` as the CLI would: a client of the turn's in-process server `name`.
const asCli = (name: string, use: (client: Client) => Promise<void>): void => {
  whileOpen = async () => {
    const servers = started['mcpServers'] as Record<string, McpSdkServerConfigWithInstance>;
    const server = servers[name];
    if (server === undefined) throw new Error(`The turn offered no server ${name}`);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.instance.connect(serverSide);
    const client = new Client({ name: 'cli', version: '1' });
    await client.connect(clientSide);
    try {
      await use(client);
    } finally {
      await client.close();
    }
  };
};

const textOf = (result: unknown): string =>
  ((result as { content: Array<{ text: string }> }).content[0] as { text: string }).text;

const isError = (result: unknown): boolean => (result as { isError?: boolean }).isError === true;

const startedText = (): string =>
  JSON.stringify(started, (key, value: unknown) => (key === 'instance' ? undefined : value));

describe('a work turn with a database attached', () => {
  // High tier (secrets, authorization). Bug caught: the tool missing from the run's list, a call
  // that does not reach the database, a write going through, or the password reaching the agent's
  // process (environment, arguments, prompt) or a log line.
  test('gives the run one read tool, answers a read and keeps the password out of the process', async () => {
    logged = [];
    const options = await turnOptions('shop_direct');
    let listed: Array<{ name: string }> = [];
    let read: unknown = null;
    let write: unknown = null;
    asCli('shop_direct', async (client) => {
      listed = (await client.listTools()).tools;
      read = await client.callTool({ name: 'query', arguments: { query: 'SELECT 1 AS one' } });
      write = await client.callTool({
        name: 'query',
        arguments: { query: 'CREATE TABLE should_not_exist (id int)' },
      });
    });
    const events = await turn(options);
    whileOpen = null;
    expect(events.at(-1)?.type).toBe('turnEnd');
    expect(listed.map(({ name }) => name)).toEqual(['query']);
    expect(started['tools']).toEqual(['Read', 'mcp__shop_direct__query', 'ToolSearch']);
    expect(started['allowedTools']).toEqual(started['tools']);
    expect(String(started['systemPrompt'])).toContain('mcp__shop_direct__query');
    expect(isError(read)).toBe(false);
    expect(JSON.parse(textOf(read))).toMatchObject({
      columns: ['one'],
      rows: [[1]],
      truncated: false,
    });
    expect(isError(write)).toBe(true);
    expect(startedText()).not.toContain(PASSWORD);
    expect(logged.join('\n')).not.toContain(PASSWORD);
  });

  // High tier (failure handling). Bug caught: a database that is down stopping the turn, or its tool
  // dropped with no word, or a call that hangs.
  test('runs the turn and answers the call with the reason when the database is not listening', async () => {
    const options = await turnOptions('shop_down', { port: 1 });
    let result: unknown = null;
    asCli('shop_down', async (client) => {
      result = await client.callTool({ name: 'query', arguments: { query: 'SELECT 1' } });
    });
    const events = await turn(options);
    whileOpen = null;
    expect(events.at(-1)?.type).toBe('turnEnd');
    expect(started['tools']).toEqual(['Read', 'mcp__shop_down__query', 'ToolSearch']);
    expect(isError(result)).toBe(true);
    expect(textOf(result)).not.toContain(PASSWORD);
  });

  // High tier (untrusted input). Bug caught: arguments the tool does not define reaching a database
  // call as something else.
  test('refuses a call that is not one text query', async () => {
    const options = await turnOptions('shop_args');
    const results: Array<unknown> = [];
    asCli('shop_args', async (client) => {
      results.push(await client.callTool({ name: 'query', arguments: {} }));
      results.push(await client.callTool({ name: 'query', arguments: { query: 5 } }));
      results.push(
        await client.callTool({ name: 'query', arguments: { query: 'SELECT 1', extra: 1 } }),
      );
      results.push(await client.callTool({ name: 'shell', arguments: { query: 'SELECT 1' } }));
    });
    await turn(options);
    whileOpen = null;
    expect(results.map(isError)).toEqual([true, true, true, true]);
  });
});

describe('a database through a bastion', () => {
  // High tier (authorization, forwarding). Bug caught: a call that does not go through the bastion's
  // forward, or the agent being given an ssh tool along with the query tool.
  test('is read through the SSH server the owner named', async () => {
    const options = await turnOptions('shop_jump', {
      bastionServerId: serverId,
      host: bastionLoopbackHost,
    });
    let result: unknown = null;
    asCli('shop_jump', async (client) => {
      result = await client.callTool({
        name: 'query',
        arguments: { query: 'SELECT 41 + 1 AS answer' },
      });
    });
    await turn(options);
    whileOpen = null;
    expect(isError(result)).toBe(false);
    expect(JSON.parse(textOf(result))).toMatchObject({ rows: [[42]] });
    expect(started['tools']).toEqual(['Read', 'mcp__shop_jump__query', 'ToolSearch']);
  });

  // High tier (authorization). Bug caught: a database reached through a bastion with the owner's SSH
  // switch off, or a failure that is not one call's error.
  test('is refused with the SSH switch off, as one failed call', async () => {
    const options = await turnOptions('shop_off', { bastionServerId: serverId });
    let result: unknown = null;
    asCli('shop_off', async (client) => {
      result = await client.callTool({ name: 'query', arguments: { query: 'SELECT 1' } });
    });
    await setSwitch(false);
    try {
      const events = await turn(options);
      expect(events.at(-1)?.type).toBe('turnEnd');
    } finally {
      await setSwitch(true);
      whileOpen = null;
    }
    expect(isError(result)).toBe(true);
    expect(textOf(result)).toContain('SSH tunnel through server');
  });

  // High tier (authorization). Bug caught: a host the bastion's key may not forward to answered with
  // a hang or someone else's rows.
  test('answers with an error for a host the bastion will not forward to', async () => {
    const options = await turnOptions('shop_far', {
      bastionServerId: serverId,
      host: 'database.example.invalid',
    });
    let result: unknown = null;
    asCli('shop_far', async (client) => {
      result = await client.callTool({ name: 'query', arguments: { query: 'SELECT 1' } });
    });
    await turn(options);
    whileOpen = null;
    expect(isError(result)).toBe(true);
  });

  // High tier (data integrity). Bug caught: an SSH server deleted while a database goes through it.
  test('keeps its SSH server from being deleted until the entry is gone', async () => {
    const { createMcpServer, deleteMcpServer } = await import('../modules/mcp/servers');
    const { deleteServer } = await import('../modules/hostAccess/servers');
    const entry = await createMcpServer(userId, {
      name: 'shop_used',
      database: {
        kind: 'postgres',
        host: postgresHost,
        port: postgresPort,
        username: 'reader',
        tls: false,
        bastionServerId: serverId,
      },
    });
    const refused = await deleteServer(userId, serverId).catch((error: unknown) => error);
    expect(refused).toMatchObject({ code: 'usedByMcpServer' });
    expect(String((refused as Error).message)).toContain('"shop_used"');
    await deleteMcpServer(userId, entry.id);
  });
});
