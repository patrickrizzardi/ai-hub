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

// High tier (untrusted input decides a rate-limit key). Bug caught: a client choosing its own
// budget by sending X-Forwarded-For or CF-Connecting-IP past the proxy check, or a LAN client
// reaching Caddy directly with a forged CF-Connecting-IP picking its own budget, or every LAN client
// or tunnel visitor sharing a proxy's budget because the header is not read, or a malformed header
// or a mapped address slipping past the match.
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
] as const)('%s', (_, peer, headers, key) => {
  expect(rateLimitKey(peer, headers, trusted)).toBe(key);
});

// A lookup that fails with this code, as node's lookup does.
const failing =
  (code: string): Resolve =>
  async () =>
    Promise.reject(Object.assign(new Error(code), { code }));

const hosts = { frontDoor: 'caddy', connector: 'hub-tunnel' };

// High tier (untrusted input decides a rate-limit key). Bug caught: a proxy name with no address
// (Caddy not running) leaving an old or default address trusted, so whoever holds it next picks
// their own budget with X-Forwarded-For; or a connector name with no address (cloudflared not
// running) leaving CF-Connecting-IP believed from whoever holds its old address.
test.each([
  ['does not exist', failing('ENOTFOUND')],
  ['has no address', async () => []],
] as const)('a proxy name that %s trusts nothing', async (_, resolve) => {
  const proxy = trustedProxy({ frontDoor: 'caddy', connector: 'hub-tunnel' }, { resolve });
  await proxy.refresh();
  expect(proxy.keyOf(CADDY, headersOf('10.1.4.20'))).toBe(CADDY);
  expect(proxy.keyOf(CONNECTOR, headersOf('10.1.4.20', '203.0.113.9'))).toBe(CONNECTOR);
});

// High tier. Bug caught: the connector's name gone (cloudflared stopped) emptying Caddy's trust, so
// every LAN client shares Caddy's budget; or a connector address trusted that Caddy's name answers
// with, or the unresolvable connector still believed.
test('an unresolvable connector trusts no CF-Connecting-IP and leaves Caddy trusted', async () => {
  const resolve: Resolve = async (host) =>
    host === 'caddy' ? [CADDY] : failing('ENOTFOUND')(host);
  const proxy = trustedProxy(hosts, { resolve });
  await proxy.refresh();
  expect(proxy.keyOf(CADDY, headersOf('10.1.4.20'))).toBe('10.1.4.20');
  expect(proxy.keyOf(CADDY, headersOf(CONNECTOR, '203.0.113.9'))).toBe(CONNECTOR);
});

// High tier. Bug caught: the connector's address trusted before it resolves, or after it moves, so
// the new holder of an old address forges CF-Connecting-IP.
test('the connector name is followed when its address changes', async () => {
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

// High tier. Bug caught: a passing DNS failure on a re-lookup dropping the proxy, so for the next
// LOOKUP_EVERY_MS every LAN client shares Caddy's budget and one person's wrong passwords lock
// everyone out of signing in; or the name gone for good still trusted.
test('a failed re-lookup keeps the last answer, and a name gone empties it', async () => {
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
