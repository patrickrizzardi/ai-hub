import { expect, test } from 'bun:test';
import { LOOKUP_EVERY_MS, rateLimitKey, trustedProxy } from './clientAddress';
import type { Resolve } from './clientAddress';

const CADDY = '172.18.0.9';
const CONNECTOR = '172.18.0.12';
const trusted = { frontDoor: new Set([CADDY]), connector: new Set([CONNECTOR]) };

const headersOf = (forwardedFor?: string, connectingIp?: string): Record<string, string> => ({
  ...(forwardedFor === undefined ? {} : { 'x-forwarded-for': forwardedFor }),
  ...(connectingIp === undefined ? {} : { 'cf-connecting-ip': connectingIp }),
});

test.each([
  [
    'a peer that is not the proxy counts as itself, both headers ignored',
    '10.1.4.20',
    headersOf('6.6.6.6', '6.6.6.7'),
    '10.1.4.20',
  ],
  [
    'the connector itself, as the peer, counts as itself',
    CONNECTOR,
    headersOf('6.6.6.6', '6.6.6.7'),
    CONNECTOR,
  ],
  ['the proxy counts as the client it names', CADDY, headersOf('10.1.4.20'), '10.1.4.20'],
  [
    'the proxy counts as the last address, the one it wrote',
    CADDY,
    headersOf('6.6.6.6, 10.1.4.20'),
    '10.1.4.20',
  ],
  ['the proxy with no header counts as itself', CADDY, headersOf(), CADDY],
  [
    'the proxy with a header that does not end in an address counts as itself',
    CADDY,
    headersOf('10.1.4.20, unknown'),
    CADDY,
  ],
  ['an IPv4-mapped peer matches the proxy', `::ffff:${CADDY}`, headersOf('10.1.4.20'), '10.1.4.20'],
  [
    'an IPv4-mapped client counts as its IPv4 address',
    CADDY,
    headersOf('::ffff:10.1.4.20'),
    '10.1.4.20',
  ],
  [
    'a LAN client sending its own CF-Connecting-IP counts as its own address',
    CADDY,
    headersOf('10.1.4.20', '203.0.113.9'),
    '10.1.4.20',
  ],
  [
    'a LAN client forging the connector in X-Forwarded-For is no tunnel traffic, the proxy writing last',
    CADDY,
    headersOf(`${CONNECTOR}, 10.1.4.20`, '203.0.113.9'),
    '10.1.4.20',
  ],
  [
    'tunnel traffic counts as the CF-Connecting-IP',
    CADDY,
    headersOf(CONNECTOR, '203.0.113.9'),
    '203.0.113.9',
  ],
  [
    'tunnel traffic counts an IPv6 visitor as its address',
    CADDY,
    headersOf(CONNECTOR, '2001:db8::7'),
    '2001:db8::7',
  ],
  [
    'tunnel traffic with a forged X-Forwarded-For before the connector counts as the CF-Connecting-IP',
    CADDY,
    headersOf(`6.6.6.6, ${CONNECTOR}`, '203.0.113.9'),
    '203.0.113.9',
  ],
  [
    'tunnel traffic with no CF-Connecting-IP counts as the connector',
    CADDY,
    headersOf(CONNECTOR),
    CONNECTOR,
  ],
  [
    'tunnel traffic with a list in CF-Connecting-IP counts as the connector',
    CADDY,
    headersOf(CONNECTOR, '6.6.6.6, 203.0.113.9'),
    CONNECTOR,
  ],
  [
    'tunnel traffic with a CF-Connecting-IP that is no address counts as the connector',
    CADDY,
    headersOf(CONNECTOR, 'unknown'),
    CONNECTOR,
  ],
] as const)(
  'High: %s (bug: a client choosing its own rate-limit budget with X-Forwarded-For or CF-Connecting-IP past the proxy check)',
  (_, peer, headers, key) => {
    expect(rateLimitKey(peer, headers, trusted)).toBe(key);
  },
);

// A lookup that fails with this code, as node's lookup does.
const failing =
  (code: string): Resolve =>
  async () =>
    Promise.reject(Object.assign(new Error(code), { code }));

const hosts = { frontDoor: 'caddy', connector: 'hub-tunnel' };

test.each([
  ['does not exist', failing('ENOTFOUND')],
  ['has no address', async () => []],
] as const)(
  'High: a proxy name that %s trusts nothing (bug: a proxy or connector name with no address leaving an old address trusted, so whoever holds it next picks their own budget)',
  async (_, resolve) => {
    const proxy = trustedProxy({ frontDoor: 'caddy', connector: 'hub-tunnel' }, { resolve });
    await proxy.refresh();
    expect(proxy.keyOf(CADDY, headersOf('10.1.4.20'))).toBe(CADDY);
    expect(proxy.keyOf(CONNECTOR, headersOf('10.1.4.20', '203.0.113.9'))).toBe(CONNECTOR);
  },
);

test('High: an unresolvable connector trusts no CF-Connecting-IP and leaves Caddy trusted (bug: the connector name gone emptying Caddy trust, so every LAN client shares Caddy budget)', async () => {
  const resolve: Resolve = async (host) =>
    host === 'caddy' ? [CADDY] : failing('ENOTFOUND')(host);
  const proxy = trustedProxy(hosts, { resolve });
  await proxy.refresh();
  expect(proxy.keyOf(CADDY, headersOf('10.1.4.20'))).toBe('10.1.4.20');
  expect(proxy.keyOf(CADDY, headersOf(CONNECTOR, '203.0.113.9'))).toBe(CONNECTOR);
});

test('High: the connector name is followed when its address changes (bug: a moved connector address still trusted, so its old holder forges CF-Connecting-IP)', async () => {
  let clock = 0;
  let connector = CONNECTOR;
  const proxy = trustedProxy(hosts, {
    now: () => clock,
    resolve: async (host) => (host === 'caddy' ? [CADDY] : [connector]),
  });
  await proxy.refresh();
  expect(proxy.keyOf(CADDY, headersOf(CONNECTOR, '203.0.113.9'))).toBe('203.0.113.9');

  connector = '172.18.0.30';
  clock += LOOKUP_EVERY_MS;
  await proxy.refresh();
  expect(proxy.keyOf(CADDY, headersOf(CONNECTOR, '203.0.113.9'))).toBe(CONNECTOR);
  expect(proxy.keyOf(CADDY, headersOf('172.18.0.30', '203.0.113.9'))).toBe('203.0.113.9');
});

test('High: a failed re-lookup keeps the last answer, and a name gone empties it (bug: a passing DNS failure dropping the proxy so every LAN client shares one budget, or a name gone for good still trusted)', async () => {
  let clock = 0;
  let resolve: Resolve = async () => [CADDY];
  const proxy = trustedProxy(
    { frontDoor: 'caddy', connector: undefined },
    { now: () => clock, resolve: async (host) => resolve(host) },
  );
  await proxy.refresh();
  expect(proxy.keyOf(CADDY, headersOf('10.1.4.20'))).toBe('10.1.4.20');

  resolve = failing('EAI_AGAIN');
  clock += LOOKUP_EVERY_MS;
  await proxy.refresh();
  expect(proxy.keyOf(CADDY, headersOf('10.1.4.20'))).toBe('10.1.4.20');

  resolve = failing('ENOTFOUND');
  clock += LOOKUP_EVERY_MS;
  await proxy.refresh();
  expect(proxy.keyOf(CADDY, headersOf('10.1.4.20'))).toBe(CADDY);
});
