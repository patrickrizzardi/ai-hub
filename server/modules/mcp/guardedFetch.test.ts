import { describe, expect, test } from 'bun:test';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { AddressRefusedError, guardedFetch, literalAddressRefusal } from './guardedFetch';
import type { Resolve } from '../sandbox';

interface Seen {
  url: string;
  host: string | null;
  authorization: string | null;
  serverName: string | undefined;
  method: string | undefined;
}

const network = (
  answers: Record<string, Response | (() => Response)>,
): { fetch: FetchLike; seen: Array<Seen> } => {
  const seen: Array<Seen> = [];
  const fetchFake: FetchLike = async (input, init) => {
    const headers = new Headers(init?.headers);
    const { tls } = (init ?? {}) as { tls?: { serverName?: string } };
    seen.push({
      url: input.toString(),
      host: headers.get('host'),
      authorization: headers.get('authorization'),
      serverName: tls?.serverName,
      method: init?.method,
    });
    const answer = answers[input.toString()];
    if (answer === undefined) return new Response('ok');
    return typeof answer === 'function' ? answer() : answer;
  };
  return { fetch: fetchFake, seen };
};

const redirectTo = (location: string, status = 302): Response =>
  new Response(null, { status, headers: { location } });

const resolvesTo =
  (table: Record<string, Array<string>>): Resolve =>
  async (host) =>
    table[host] ?? [];

describe('literal address refusal', () => {
  const refused = [
    'https://127.0.0.1:8443/mcp',
    'https://127.1/mcp',
    'https://2130706433/mcp',
    'https://0x7f.0.0.1/mcp',
    'https://[::1]/mcp',
    'https://[::ffff:127.0.0.1]/mcp',
    'https://169.254.169.254/latest/meta-data',
    'https://[fe80::1]/mcp',
    'https://0.0.0.0/mcp',
    'https://localhost/mcp',
    'https://LOCALHOST./mcp',
    'https://mcp.localhost/mcp',
  ];
  const allowed = [
    'https://192.168.1.20/mcp',
    'https://10.0.0.5:8443/mcp',
    'https://172.16.0.9/mcp',
    'https://[fd00::5]/mcp',
    'https://mcp.example.com/mcp',
    'https://93.184.216.34/mcp',
  ];
  test.each(refused)('High: loopback or link-local reached the hub host: %s', (url) => {
    expect(literalAddressRefusal(url)).not.toBeNull();
  });
  test.each(allowed)('High: a LAN or public MCP server stopped from connecting: %s', (url) => {
    expect(literalAddressRefusal(url)).toBeNull();
  });
});

describe('guarded fetch', () => {
  test('High: a name that resolves to loopback, link-local or among others, reached the hub host', async () => {
    const resolve = resolvesTo({
      'a.example.com': ['127.0.0.1'],
      'b.example.com': ['93.184.216.34', '169.254.169.254'],
      'c.example.com': ['::1'],
    });
    for (const host of ['a', 'b', 'c']) {
      const { fetch: base, seen } = network({});
      const call = guardedFetch(base, resolve)(`https://${host}.example.com/mcp`);
      await expect(call).rejects.toBeInstanceOf(AddressRefusedError);
      expect(seen).toEqual([]);
    }
  });

  test('High: a name resolved once and connected to a second answer (DNS rebinding)', async () => {
    let asked = 0;
    const resolve: Resolve = async () => {
      asked += 1;
      return asked === 1 ? ['192.168.1.20'] : ['127.0.0.1'];
    };
    const { fetch: base, seen } = network({});
    await guardedFetch(base, resolve)('https://nas.example.com:8443/mcp?x=1');
    expect(asked).toBe(1);
    expect(seen).toEqual([
      {
        url: 'https://192.168.1.20:8443/mcp?x=1',
        host: 'nas.example.com:8443',
        authorization: null,
        serverName: 'nas.example.com',
        method: undefined,
      },
    ]);
  });

  test('High: a redirect to loopback, to a name that resolves there, or to metadata was followed', async () => {
    const resolve = resolvesTo({
      'start.example.com': ['93.184.216.34'],
      'inner.example.com': ['127.0.0.1'],
    });
    for (const target of [
      'https://127.0.0.1:9000/secret',
      'https://inner.example.com/secret',
      'https://169.254.169.254/latest/meta-data',
      '//[::1]/secret',
    ]) {
      const { fetch: base, seen } = network({
        'https://93.184.216.34/start': redirectTo(target),
      });
      const call = guardedFetch(base, resolve)('https://start.example.com/start');
      await expect(call).rejects.toBeInstanceOf(AddressRefusedError);
      expect(seen.map((request) => request.url)).toEqual(['https://93.184.216.34/start']);
    }
  });

  test('Medium: a redirect to a public address still works, and the key does not follow it to another origin', async () => {
    const resolve = resolvesTo({
      'start.example.com': ['93.184.216.34'],
      'other.example.com': ['93.184.216.35'],
    });
    const { fetch: base, seen } = network({
      'https://93.184.216.34/start': redirectTo('https://other.example.com/next', 303),
    });
    const response = await guardedFetch(base, resolve)('https://start.example.com/start', {
      method: 'POST',
      body: 'x',
      headers: { Authorization: 'Bearer secret' },
    });
    expect(await response.text()).toBe('ok');
    expect(seen.map((request) => [request.url, request.authorization, request.method])).toEqual([
      ['https://93.184.216.34/start', 'Bearer secret', 'POST'],
      ['https://93.184.216.35/next', null, 'GET'],
    ]);
  });

  test('Medium: the caller that refuses redirects, or handles them itself, keeps that', async () => {
    const resolve = resolvesTo({ 'start.example.com': ['93.184.216.34'] });
    const { fetch: base } = network({
      'https://93.184.216.34/start': () => redirectTo('https://elsewhere.example.com/'),
    });
    await expect(
      guardedFetch(base, resolve)('https://start.example.com/start', { redirect: 'error' }),
    ).rejects.toBeInstanceOf(TypeError);
    const manual = await guardedFetch(base, resolve)('https://start.example.com/start', {
      redirect: 'manual',
    });
    expect(manual.status).toBe(302);
  });
});
