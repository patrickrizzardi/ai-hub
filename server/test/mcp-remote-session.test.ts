import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { connectRemote } from '../modules/mcp/remoteClient';
import type { RemoteConnection } from '../modules/mcp/remoteClient';
import { startLoopbackMcp } from './fakeLoopbackMcp';
import type { LoopbackMcp } from './fakeLoopbackMcp';

/*
 * The session a remote MCP server issues (modules/mcp/remoteClient.ts connectRemote), across the
 * network boundary: a stateful service on a local port that answers 404 to a session it forgot.
 */

let service: LoopbackMcp;

beforeAll(() => {
  service = startLoopbackMcp();
});

afterAll(async () => {
  await service.stop();
});

const connect = async (): Promise<RemoteConnection> => {
  const connected = await connectRemote({
    name: 'unreal',
    url: `http://127.0.0.1:${service.port}/mcp`,
    bearerToken: null,
    fetch: async (input, init) => fetch(input, init),
  });
  if (!connected.ok) throw new Error(connected.error);
  return connected.connection;
};

describe('a remote MCP server that lost its session', () => {
  // High tier (failure handling). Bug caught: several calls that all find the session lost each
  // making a new one and ending the one another call is using, so calls fail or run on a session
  // that is closed under them; the fix is one replacement session that the calls share.
  test('gets one replacement session, which the calls that found it lost all use', async () => {
    const connection = await connect();
    service.restart();
    const startedBefore = service.sessionsStarted();
    const names = ['a', 'b', 'c', 'd'];
    const answers = await Promise.all(
      names.map((name) => connection.callChecked('place_actor', { name })),
    );
    expect(answers.map(({ result }) => result.isError ?? false)).toEqual(names.map(() => false));
    expect(service.sessionsStarted() - startedBefore).toBe(1);
    expect(
      service.calls.filter((call) => names.includes((call.args as { name: string }).name)),
    ).toHaveLength(names.length);
    await connection.close();
  });
});
