import { expect, test } from 'bun:test';
import { LOOKUP_EVERY_MS, rateLimitKey, trustedProxy } from './clientAddress';
import type { Resolve } from './clientAddress';

const CADDY = '172.18.0.9';
const proxies = new Set([CADDY]);

// High tier (untrusted input decides a rate-limit key). Bug caught: a client choosing its own
// budget by sending X-Forwarded-For past the proxy check, or every LAN client sharing the proxy's
// budget because the proxy's header is not read, or a malformed header or a mapped address slipping
// past the match.
test.each([
  [
    'a peer that is not the proxy counts as itself, its header ignored',
    '10.1.4.20',
    '6.6.6.6',
    '10.1.4.20',
  ],
  ['the proxy counts as the client it names', CADDY, '10.1.4.20', '10.1.4.20'],
  [
    'the proxy counts as the last address, the one it wrote',
    CADDY,
    '6.6.6.6, 10.1.4.20',
    '10.1.4.20',
  ],
  ['the proxy with no header counts as itself', CADDY, undefined, CADDY],
  [
    'the proxy with a header that does not end in an address counts as itself',
    CADDY,
    '10.1.4.20, unknown',
    CADDY,
  ],
  ['an IPv4-mapped peer matches the proxy', `::ffff:${CADDY}`, '10.1.4.20', '10.1.4.20'],
  ['an IPv4-mapped client counts as its IPv4 address', CADDY, '::ffff:10.1.4.20', '10.1.4.20'],
] as const)('%s', (_, peer, forwardedFor, key) => {
  expect(rateLimitKey(peer, forwardedFor, proxies)).toBe(key);
});

// A lookup that fails with this code, as node's lookup does.
const failing =
  (code: string): Resolve =>
  async () =>
    Promise.reject(Object.assign(new Error(code), { code }));

// High tier (untrusted input decides a rate-limit key). Bug caught: a proxy name with no address
// (Caddy not running) leaving an old or default address trusted, so whoever holds it next picks
// their own budget with X-Forwarded-For.
test.each([
  ['does not exist', failing('ENOTFOUND')],
  ['has no address', async () => []],
] as const)('a proxy name that %s trusts nothing', async (_, resolve) => {
  const proxy = trustedProxy('caddy', { resolve });
  await proxy.refresh();
  expect(proxy.keyOf(CADDY, '10.1.4.20')).toBe(CADDY);
});

// High tier. Bug caught: a passing DNS failure on a re-lookup dropping the proxy, so for the next
// LOOKUP_EVERY_MS every LAN client shares Caddy's budget and one person's wrong passwords lock
// everyone out of signing in; or the name gone for good still trusted.
test('a failed re-lookup keeps the last answer, and a name gone empties it', async () => {
  let clock = 0;
  let resolve: Resolve = async () => [CADDY];
  const proxy = trustedProxy('caddy', { now: () => clock, resolve: async (host) => resolve(host) });
  await proxy.refresh();
  expect(proxy.keyOf(CADDY, '10.1.4.20')).toBe('10.1.4.20');

  resolve = failing('EAI_AGAIN');
  clock += LOOKUP_EVERY_MS;
  await proxy.refresh();
  expect(proxy.keyOf(CADDY, '10.1.4.20')).toBe('10.1.4.20');

  resolve = failing('ENOTFOUND');
  clock += LOOKUP_EVERY_MS;
  await proxy.refresh();
  expect(proxy.keyOf(CADDY, '10.1.4.20')).toBe(CADDY);
});
