import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from 'bun:test';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as sdk from '@anthropic-ai/claude-agent-sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import type { startTurn } from '../modules/claude/execute';
import type { SessionEvent } from '../../shared/validation/SessionEvent';
import { setEnv } from './envVars';
import { PIXEL_PNG, startLoopbackMcp } from './fakeLoopbackMcp';
import type { LoopbackMcp } from './fakeLoopbackMcp';
import { startScratchDatabase, TEST_CLAUDE_TOKEN } from './harness';
import type { ScratchDatabase } from './harness';
import { loadSshdFixtures } from './sshdFixtures';
import type { SshdFixtures } from './sshdFixtures';

/*
 * A work turn with an MCP server that runs on the owner's SSH server (modules/mcp/tunnel.ts,
 * hostAccess/portForward.ts). The real turn loop, the real connector and a real sshd (sshdFixtures.ts)
 * run over a scratch database; the service is a stateful Streamable HTTP MCP server on the loopback of
 * this machine (fakeLoopbackMcp.ts), reached only through the sshd's port forward. Only the SDK's
 * `startup` is replaced, by a fake CLI that records the options it was started with. High tier
 * (authorization, untrusted input): what the agent is shown and can reach, that the tunnel comes back
 * after a lost link or a restarted service, that a failure is one line and not a failed turn, and that
 * nothing outlives its server.
 */

let db: ScratchDatabase;
let fixtures: SshdFixtures;
let run: typeof startTurn;
let service: LoopbackMcp;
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
  service = startLoopbackMcp();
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
  await service.stop();
  await db.stop();
  await rm(ownTemporaryFolder, { recursive: true, force: true });
});

// An agent with an MCP server on SSH server `onServer`, and the options a work turn of it runs with.
const turnOptions = async (
  name: string,
  place: { serverId?: number; port?: number } = {},
): ReturnType<typeof import('../modules/sessions/runOptions').buildRunOptions> => {
  const { createMcpServer } = await import('../modules/mcp/servers');
  const { saveAgent, findAgent } = await import('../modules/library/agents');
  const { buildRunOptions } = await import('../modules/sessions/runOptions');
  const mcp = await createMcpServer(userId, {
    name,
    ssh: { serverId: place.serverId ?? serverId, port: place.port ?? service.port, path: '/mcp' },
  });
  const { id } = await saveAgent(userId, {
    name: `Builder ${crypto.randomUUID()}`,
    definition: 'You build.',
    defaultModel: 'haiku',
    defaultEffort: 'low',
    tools: ['Read'],
    mcpServerIds: [mcp.id],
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
  await run('build', { userId, id: crypto.randomUUID() }, options, {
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

// The hub's own ssh processes (the connection masters), read from /proc: no pkill here.
const sshMasters = async (): Promise<Array<number>> => {
  const masters: Array<number> = [];
  for (const entry of await readdir('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    const cmdline = await readFile(`/proc/${entry}/cmdline`, 'utf8').catch(() => '');
    const [program = ''] = cmdline.split('\0');
    if (
      program.endsWith('/ssh') &&
      cmdline.includes(join(ownTemporaryFolder, 'hub-server-access'))
    ) {
      masters.push(Number(entry));
    }
  }
  return masters;
};

const connectionFolders = async (): Promise<Array<string>> => {
  const root = join(tmpdir(), `hub-server-access-${process.getuid?.() ?? 0}`);
  return (await readdir(root).catch(() => [])).filter((entry) => entry.startsWith('c-'));
};

const textOf = (result: unknown): string =>
  JSON.stringify((result as { content: unknown }).content);

describe('a work turn with an MCP server on an SSH server', () => {
  // High tier (authorization, forwarding). Bug caught: the service's tools missing from the run's
  // list, a call that does not reach the service, the request reaching it with another Host than
  // 127.0.0.1:<its port>, or the agent being given a shell or an ssh tool along with them.
  test('gives the run the service tools and reaches the service through the tunnel', async () => {
    const options = await turnOptions('unreal_a');
    let listed: Array<string> = [];
    let placed: unknown = null;
    asCli('unreal_a', async (client) => {
      listed = (await client.listTools()).tools.map(({ name }) => name);
      placed = await client.callTool({ name: 'place_actor', arguments: { name: 'cube' } });
    });
    const events = await turn(options);
    whileOpen = null;
    expect(events.at(-1)?.type).toBe('turnEnd');
    expect(listed).toEqual(['place_actor', 'capture']);
    expect(started['tools']).toEqual([
      'Read',
      'mcp__unreal_a__place_actor',
      'mcp__unreal_a__capture',
      'ToolSearch',
    ]);
    expect(started['allowedTools']).toEqual(started['tools']);
    expect(service.calls.at(-1)).toEqual({ tool: 'place_actor', args: { name: 'cube' } });
    expect(textOf(placed)).toContain('placed');
    expect(new Set(service.hosts)).toEqual(new Set([`127.0.0.1:${service.port}`]));
  });

  // High tier (untrusted input). Bug caught: a megabyte of base64 handed to the model as text, or
  // the picture dropped, when the service answers an image as JSON text.
  test('gives the agent a captured image as an image block with no base64 in the text', async () => {
    const options = await turnOptions('unreal_b');
    let captured: Awaited<ReturnType<Client['callTool']>> | null = null;
    asCli('unreal_b', async (client) => {
      captured = await client.callTool({ name: 'capture', arguments: {} });
    });
    await turn(options);
    whileOpen = null;
    const content = (captured as unknown as { content: Array<Record<string, unknown>> }).content;
    expect(content.find((block) => block['type'] === 'image')).toMatchObject({
      type: 'image',
      mimeType: 'image/png',
      data: PIXEL_PNG,
    });
    const text = content.filter((block) => block['type'] === 'text').map((block) => block['text']);
    expect(JSON.stringify(text)).not.toContain(PIXEL_PNG);
  });

  // High tier (failure handling). Bug caught: a lost connection (the master killed) or a restarted
  // service (every session gone, answered 404) failing the call for good instead of coming back.
  test('comes back after the connection is killed and the service restarts', async () => {
    const options = await turnOptions('unreal_c');
    let after: unknown = null;
    asCli('unreal_c', async (client) => {
      await client.callTool({ name: 'place_actor', arguments: { name: 'before' } });
      for (const pid of await sshMasters()) process.kill(pid, 'SIGKILL');
      // the hub notices a dead master by its exit, which arrives a moment after the kill
      while ((await sshMasters()).length > 0) await Bun.sleep(5);
      await Bun.sleep(50);
      service.restart();
      after = await client.callTool({ name: 'place_actor', arguments: { name: 'after' } });
    });
    await turn(options);
    whileOpen = null;
    expect(textOf(after)).toContain('placed');
    expect(
      service.calls.filter((call) => JSON.stringify(call.args).includes('after')),
    ).toHaveLength(1);
  });

  // High tier (failure handling). Bug caught: an unreachable service stopping the turn, or its tools
  // dropped with no line telling the agent, or one line per attempt.
  test('runs the turn with one failed line when the service is not listening', async () => {
    const dead = startLoopbackMcp();
    const closedPort = dead.port;
    await dead.stop();
    const options = await turnOptions('unreal_d', { port: closedPort });
    const events = await turn(options);
    expect(events.at(-1)?.type).toBe('turnEnd');
    expect(started['tools']).toEqual(['Read']);
    const lines = String(started['systemPrompt'])
      .split('\n')
      .filter((line) => line.includes('"unreal_d"'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('could not be reached, so you have none of its tools this turn');
  });

  // High tier (authorization). Bug caught: a tunnel opened, or the service reached, with the owner's
  // SSH switch off.
  test('refuses with the SSH switch off, opens no connection and sends the service nothing', async () => {
    const options = await turnOptions('unreal_e');
    const before = service.hosts.length;
    await setSwitch(false);
    try {
      const events = await turn(options);
      expect(events.at(-1)?.type).toBe('turnEnd');
    } finally {
      await setSwitch(true);
    }
    expect(started['tools']).toEqual(['Read']);
    const line = String(started['systemPrompt'])
      .split('\n')
      .find((candidate) => candidate.includes('"unreal_e"'));
    expect(line).toContain('SSH tunnel through server');
    expect(service.hosts.length).toBe(before);
  });

  // High tier (authorization). Bug caught: a key that may not forward (the observe account's, which
  // has no port forwarding) giving the agent a tunnel anyway, or an unclear failure.
  test('refuses cleanly through a server whose key may not forward', async () => {
    const observe = await makeSshServer(userId, fixtures.keys.observe, fixtures.users.observe);
    const options = await turnOptions('unreal_f', { serverId: observe.id });
    const before = service.hosts.length;
    const events = await turn(options);
    expect(events.at(-1)?.type).toBe('turnEnd');
    expect(started['tools']).toEqual(['Read']);
    const line = String(started['systemPrompt'])
      .split('\n')
      .find((candidate) => candidate.includes('"unreal_f"'));
    expect(line).toContain(`SSH tunnel through server "${observe.name}"`);
    expect(service.hosts.length).toBe(before);
  });
});

describe('the tunnel of an MCP server', () => {
  // High tier (authorization). Bug caught: the forward reaching a port the owner did not name: the
  // sshd's key allows 127.0.0.1 only, and the hub asks for the saved port and nothing else.
  test('reaches only the saved port of the server loopback', async () => {
    const other = startLoopbackMcp();
    try {
      const options = await turnOptions('unreal_g');
      let placed: unknown = null;
      asCli('unreal_g', async (client) => {
        placed = await client.callTool({ name: 'place_actor', arguments: { name: 'only' } });
      });
      await turn(options);
      whileOpen = null;
      expect(textOf(placed)).toContain('placed');
      expect(other.hosts).toEqual([]);
    } finally {
      await other.stop();
    }
  });

  // High tier (data integrity: no leftover process or file). Bug caught: a forward, ssh master or
  // connection folder outliving its MCP server or the hub's connections; an SSH server deleted
  // while an MCP server runs on it.
  test('ends with its MCP server and the connections, and its SSH server cannot be deleted while used', async () => {
    const { createMcpServer, deleteMcpServer } = await import('../modules/mcp/servers');
    const { deleteServer } = await import('../modules/hostAccess/servers');
    const { closeAllServerConnections } = await import('../modules/hostAccess/serverConnector');
    const mcp = await createMcpServer(userId, {
      name: 'unreal_h',
      ssh: { serverId, port: service.port, path: '/mcp' },
    });
    const refused = await deleteServer(userId, serverId).catch((error: unknown) => error);
    expect(refused).toMatchObject({ code: 'usedByMcpServer' });
    await deleteMcpServer(userId, mcp.id);
    // the other MCP servers of this file still use the forward, so the connection stays up
    await closeAllServerConnections();
    expect(await sshMasters()).toEqual([]);
    expect(await connectionFolders()).toEqual([]);
  });
});
