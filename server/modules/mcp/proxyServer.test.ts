import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  FAKE_MCP_URL,
  MAKE_MODEL_RESULT,
  REMOTE_TOOLS,
  startFakeMcpServer,
} from '../../test/fakeMcpServer';
import type { FakeMcpServer } from '../../test/fakeMcpServer';
import { connectRemote, useRemoteFetch } from './remoteClient';
import { listedToolName, proxyServer } from './proxyServer';

/*
 * The foundation of remote MCP servers: the hub connects as an MCP client over Streamable HTTP,
 * lists the remote's tools, and offers them to the agent's run as an in-process server of its own
 * name. The agent's CLI talks to that server through the SDK's transport; here a client over an
 * in-memory pair stands in for the CLI, on the same server instance the run's mcpServers carries.
 * High tier: the model must see each tool's JSON Schema unchanged (a lossy zod round trip would
 * hand it a schema the remote then refuses), and the call must reach the remote with the key and
 * answer its blocks as given.
 */

const KEY = 'msy_test_key_123';
let remote: FakeMcpServer;

beforeAll(() => {
  remote = startFakeMcpServer(KEY);
  useRemoteFetch(remote.fetchTo);
});

afterAll(async () => {
  useRemoteFetch();
  await remote.stop();
});

describe('a remote server offered as an in-process one', () => {
  // Bug caught: a schema converted through zod (losing $ref, oneOf, additionalProperties, format);
  // a call that loses the key or an image/resource block on the way back.
  test('lists the remote JSON Schema unchanged and forwards a call with the key', async () => {
    const connected = await connectRemote({ name: 'meshy', url: FAKE_MCP_URL, bearerToken: KEY });
    if (!connected.ok) throw new Error(connected.error);
    const served = proxyServer('meshy', connected.connection);
    expect(served.name).toBe('meshy');
    const [serverSide, agentSide] = InMemoryTransport.createLinkedPair();
    await served.instance.connect(serverSide);
    const cli = new Client({ name: 'cli', version: '1.0.0' });
    await cli.connect(agentSide);

    const { tools } = await cli.listTools();
    // a tool marked always-loaded is never deferred, so the first request would carry its schema
    expect(tools.map((tool) => tool._meta?.['anthropic/alwaysLoad'])).toEqual(
      tools.map(() => undefined),
    );
    expect(
      tools.map(({ inputSchema, name, description }) => ({ inputSchema, name, description })),
    ).toEqual(
      REMOTE_TOOLS.map(({ inputSchema, name, description }) => ({
        inputSchema,
        name,
        description,
      })),
    );

    const result = await cli.callTool({
      name: 'make_model',
      arguments: { prompt: 'a cat', size: 64 },
    });
    expect(result).toEqual(MAKE_MODEL_RESULT);
    expect(remote.calls.at(-1)).toEqual({
      authorization: `Bearer ${KEY}`,
      tool: 'make_model',
      args: { prompt: 'a cat', size: 64 },
    });

    const failed = await cli.callTool({ name: 'broken', arguments: {} });
    expect(failed.isError).toBe(true);

    await cli.close();
    await connected.connection.close();
  });

  // Bug caught: a rejected key reported as a thrown error or silently as no tools, or its text
  // carrying the key.
  test('a wrong key is a named failure, not a thrown error', async () => {
    const connected = await connectRemote({
      name: 'meshy',
      url: FAKE_MCP_URL,
      bearerToken: 'wrong_key',
    });
    expect(connected.ok).toBe(false);
    if (connected.ok) return;
    expect(connected.error).toContain('rejected the key');
    expect(connected.error).not.toContain('wrong_key');
  });

  test('names a tool the way the CLI does', () => {
    expect(listedToolName('meshy', 'make.model')).toBe('mcp__meshy__make_model');
  });
});
