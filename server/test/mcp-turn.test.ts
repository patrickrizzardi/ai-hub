import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from 'bun:test';
import * as sdk from '@anthropic-ai/claude-agent-sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import type { startTurn } from '../modules/claude/execute';
import type { SessionEvent } from '../../shared/validation/SessionEvent';
import { FAKE_MCP_URL, MAKE_MODEL_RESULT, REMOTE_TOOLS, startFakeMcpServer } from './fakeMcpServer';
import type { FakeMcpServer } from './fakeMcpServer';
import { startScratchDatabase, TEST_CLAUDE_TOKEN } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * A work turn with remote MCP servers attached (modules/mcp/turnServers.ts, claude/execute.ts). The
 * real turn loop runs over a scratch database with the real servers, key and agent rows; only the
 * SDK's `startup` is replaced, by a fake CLI that records the options it was started with and
 * streams one result, and the remote server is a local one behind the hub's own fetch seam
 * (fakeMcpServer.ts). High tier (secrets, authorization): what the model is shown, what a call
 * sends, and that the key is in nothing the agent's process is started with.
 */

const KEY = `msy_turn_${crypto.randomUUID().replaceAll('-', '')}`;

let db: ScratchDatabase;
let run: typeof startTurn;
let fake: FakeMcpServer;
let userId: number;
let remote: typeof import('../modules/mcp/remoteClient');
let logged: Array<string> = [];
// When true the remote server cannot be reached, as when its host goes away mid-turn.
let remoteDown = false;

// The options the fake CLI was started with, and what it does while the turn is open.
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

beforeAll(async () => {
  db = await startScratchDatabase();
  const { default: User } = await import('../database/models/User');
  const { createAccount } = await import('../modules/secrets/accounts');
  const user = await User.create({ email: 'm@test.local', password: 'unused', name: 'M' });
  userId = user.id;
  await createAccount(userId, { name: 'Claude', token: TEST_CLAUDE_TOKEN });
  fake = startFakeMcpServer(KEY);
  remote = await import('../modules/mcp/remoteClient');
  remote.useRemoteFetch(async (input, init) =>
    remoteDown ? Promise.reject(new Error('connection refused')) : fake.fetchTo(input, init),
  );
  await mock.module('@anthropic-ai/claude-agent-sdk', () => ({ ...sdk, startup: fakeStartup }));
  ({ startTurn: run } = await import('../modules/claude/execute'));
  for (const method of ['log', 'info', 'warn', 'error'] as const) {
    spyOn(console, method).mockImplementation((...parts: Array<unknown>) => {
      logged.push(parts.map(String).join(' '));
    });
  }
});

afterAll(async () => {
  remote.useRemoteFetch();
  await fake.stop();
  await db.stop();
});

// An agent with these servers attached, and the options a work (or consult) turn of it runs with.
const turnOptions = async (
  servers: Array<{ name: string; apiKey: string }>,
  mode: 'work' | 'consult' = 'work',
): ReturnType<typeof import('../modules/sessions/runOptions').buildRunOptions> => {
  const { createMcpServer } = await import('../modules/mcp/servers');
  const { saveAgent, findAgent } = await import('../modules/library/agents');
  const { buildRunOptions } = await import('../modules/sessions/runOptions');
  const ids: Array<number> = [];
  for (const server of servers) {
    ids.push((await createMcpServer(userId, { ...server, url: FAKE_MCP_URL })).id);
  }
  const { id } = await saveAgent(userId, {
    name: `Maker ${crypto.randomUUID()}`,
    definition: 'You make.',
    defaultModel: 'haiku',
    defaultEffort: 'low',
    tools: ['Read'],
    mcpServerIds: ids,
  });
  return buildRunOptions(await findAgent(userId, id), '/workspaces/unused', 'mcp', {
    sessionId: crypto.randomUUID(),
    hubTools: null,
    lineContext: [],
    mode,
    rows: { runbooks: [], rules: [], notes: [] },
  });
};

const turn = async (
  options: Awaited<ReturnType<typeof turnOptions>>,
): Promise<Array<SessionEvent>> => {
  const events: Array<SessionEvent> = [];
  await run('make a model', { userId, id: crypto.randomUUID() }, options, {
    emit: (event) => events.push(event),
  }).done;
  return events;
};

// Everything the CLI was started with as text, in-process servers left out (they are not text).
const startedText = (): string =>
  JSON.stringify(started, (name, value: unknown) => (name === 'instance' ? undefined : value));

const instanceOf = (name: string): McpSdkServerConfigWithInstance => {
  const servers = started['mcpServers'] as Record<string, McpSdkServerConfigWithInstance>;
  const server = servers[name];
  if (server === undefined) throw new Error(`The turn offered no server ${name}`);
  return server;
};

describe('a work turn with an MCP server attached', () => {
  // High tier (secrets, forwarding). Bug caught: tools missing from the run's list or allowed list,
  // a schema changed on the way to the model, a call without the owner's key or with a changed
  // result, the key reaching the agent's process (environment, arguments, prompt) or a log line.
  test('gives the run the remote tools, forwards its calls with the key and keeps the key out of the process', async () => {
    logged = [];
    const options = await turnOptions([{ name: 'meshy', apiKey: KEY }]);
    let seenTools: Array<{ name: string; inputSchema: unknown; _meta?: unknown }> = [];
    let called: Awaited<ReturnType<Client['callTool']>> | null = null;
    whileOpen = async () => {
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await instanceOf('meshy').instance.connect(serverSide);
      const client = new Client({ name: 'cli', version: '1' });
      await client.connect(clientSide);
      seenTools = (await client.listTools()).tools;
      called = await client.callTool({ name: 'make_model', arguments: { prompt: 'a cat' } });
      await client.close();
    };
    try {
      const events = await turn(options);
      expect(events.at(-1)?.type).toBe('turnEnd');
    } finally {
      whileOpen = null;
    }

    const expected = ['mcp__meshy__make_model', 'mcp__meshy__broken'];
    expect(started['tools']).toEqual(['Read', ...expected, 'ToolSearch']);
    expect(started['allowedTools']).toEqual(['Read', ...expected, 'ToolSearch']);
    expect(String(started['systemPrompt'])).toContain(
      '\nMCP server tools\n- mcp__meshy__make_model:',
    );
    expect(seenTools.map(({ name, inputSchema }) => ({ name, inputSchema }))).toEqual(
      REMOTE_TOOLS.map(({ name, inputSchema }) => ({ name, inputSchema })),
    );
    expect(called).toMatchObject({ content: MAKE_MODEL_RESULT.content });
    expect(fake.calls.at(-1)).toEqual({
      authorization: `Bearer ${KEY}`,
      tool: 'make_model',
      args: { prompt: 'a cat' },
    });

    expect(startedText()).not.toContain(KEY);
    expect(logged.join('\n')).not.toContain(KEY);
  });

  // High tier (authorization). Bug caught: a consultant, which holds only read tools, being handed
  // an agent's remote servers.
  test('gives a consult session none', async () => {
    const options = await turnOptions([{ name: 'meshy_two', apiKey: KEY }], 'consult');
    expect(options.remoteMcp).toBeUndefined();
    await turn(options);
    expect(started['tools']).toEqual(['Read']);
    expect(Object.keys((started['mcpServers'] as object | undefined) ?? {})).toEqual([]);
  });

  // High tier (failure handling). Bug caught: a server that refuses the key stopping the turn, or its
  // tools dropped with the agent never told, or the refusal's text leaking the key.
  test('still runs when a server refuses its key, and tells the agent which one and why', async () => {
    logged = [];
    const wrongKey = `${KEY}_wrong`;
    const options = await turnOptions([
      { name: 'meshy_good', apiKey: KEY },
      { name: 'meshy_bad', apiKey: wrongKey },
    ]);
    const events = await turn(options);
    expect(events.at(-1)?.type).toBe('turnEnd');
    expect(started['tools']).toEqual([
      'Read',
      'mcp__meshy_good__make_model',
      'mcp__meshy_good__broken',
      'ToolSearch',
    ]);
    const prompt = String(started['systemPrompt']);
    const lines = prompt.split('\n').filter((line) => line.includes('"meshy_bad"'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('could not be reached, so you have none of its tools this turn');
    expect(lines[0]).toContain('rejected the key');
    expect(prompt).not.toContain('"meshy_good" is attached to you but could not be reached');
    expect(startedText()).not.toContain(KEY);
    expect(logged.join('\n')).not.toContain(wrongKey);
  });

  // High tier (failure handling). Bug caught: a failed call throwing past the turn, or answering with
  // text that does not name the server or the failure.
  test('answers a call that fails as an error result naming the server', async () => {
    const options = await turnOptions([{ name: 'meshy_calls', apiKey: KEY }]);
    let called: Awaited<ReturnType<Client['callTool']>> | null = null;
    whileOpen = async () => {
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await instanceOf('meshy_calls').instance.connect(serverSide);
      const client = new Client({ name: 'cli', version: '1' });
      await client.connect(clientSide);
      remoteDown = true;
      called = await client.callTool({ name: 'make_model', arguments: { prompt: 'a cat' } });
      await client.close();
    };
    try {
      await turn(options);
    } finally {
      whileOpen = null;
      remoteDown = false;
    }
    expect(JSON.stringify(called)).toContain('MCP server \\"meshy_calls\\" failed on make_model: ');
    expect(called).toMatchObject({ isError: true });
    expect(JSON.stringify(called)).not.toContain(KEY);
  });
});
