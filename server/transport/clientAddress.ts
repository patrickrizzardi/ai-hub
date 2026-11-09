import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

/*
 * The address the rate limiters count a request under (app.ts, the global limit; http/auth.ts, the
 * sign-up and sign-in limits).
 *
 * The hub is reached two ways. On its loopback-published port the socket peer is the caller, or
 * Docker's port proxy on this machine. Through the LAN front door (compose.yml `caddy`, docs/lan.md)
 * every request's socket peer is Caddy's container, so keyed on the peer alone everyone on the LAN
 * would share one budget, and ten wrong passwords from anyone would lock everyone out of signing in
 * for a minute.
 *
 * So a request whose socket peer is the trusted proxy counts under the last address in its
 * X-Forwarded-For, the one the proxy wrote: Caddy trusts no proxy in front of itself, so it replaces
 * any X-Forwarded-For a client sends with that client's own address. From any other peer the header
 * is ignored and the peer counts, so no client can pick its own budget by sending the header. A
 * header from the proxy that does not end in an IP address counts under the proxy. This is the only
 * place that reads the header: the library's own reading is off (app.ts, ipSecurity).
 *
 * The proxy is named, not numbered (HUB_TRUSTED_PROXY_HOST, `caddy` in compose.yml): a container's
 * address can change when it is recreated, so the name is looked up again once the last lookup is
 * LOOKUP_EVERY_MS old, on the next request and without holding it up. A lookup that answers replaces
 * the trusted set; one that says the name does not exist (Caddy not running) or has no address
 * empties it, so nothing is trusted. A lookup that fails any other way, or takes longer than
 * LOOKUP_TIMEOUT_MS, keeps the set the last answer gave: a passing DNS hiccup does not count every
 * LAN client as the proxy. Before the first answer nothing is trusted.
 *
 * IPv6 addresses are not masked to a prefix as the library's default key masks them: nothing reaches
 * the hub over IPv6 (the compose networks are IPv4, and Caddy is published on one IPv4 address).
 */

export const LOOKUP_EVERY_MS = 10_000;
export const LOOKUP_TIMEOUT_MS = 2_000;

// The answers that mean the name has no address: Docker's DNS says so for a container not running.
const NO_SUCH_NAME = new Set(['ENOTFOUND', 'ENODATA']);

// The addresses a name has; node's lookup unless a test passes its own.
export type Resolve = (host: string) => Promise<Array<string>>;

const resolveWithDns: Resolve = async (host) =>
  (await lookup(host, { all: true })).map((entry) => entry.address);

// '::ffff:172.18.0.5' as '172.18.0.5', so an IPv4 peer matches its lookup whichever form the socket
// gives
const unmapped = (address: string): string => {
  const lowered = address.toLowerCase();
  return lowered.startsWith('::ffff:') && isIP(lowered.slice(7)) === 4 ? lowered.slice(7) : lowered;
};

// The key for one request: its socket peer, or the client the trusted proxy names.
export const rateLimitKey = (
  peer: string,
  forwardedFor: string | undefined,
  proxies: ReadonlySet<string>,
): string => {
  const from = unmapped(peer);
  if (!proxies.has(from)) return from;
  const last = (forwardedFor ?? '').split(',').at(-1)?.trim() ?? '';
  return isIP(last) === 0 ? from : unmapped(last);
};

export interface TrustedProxy {
  // the key for a request from this peer with this X-Forwarded-For; starts a lookup when due
  keyOf: (peer: string, forwardedFor: string | undefined) => string;
  // looks the name up now; resolves once the lookup has answered, failed or timed out, never rejects
  refresh: () => Promise<void>;
}

export interface TrustedProxyOptions {
  now?: () => number;
  resolve?: Resolve;
}

export const trustedProxy = (
  host: string | undefined,
  { now = Date.now, resolve = resolveWithDns }: TrustedProxyOptions = {},
): TrustedProxy => {
  let proxies: ReadonlySet<string> = new Set();
  let lookedUpAt = Number.NEGATIVE_INFINITY;
  let pending: Promise<void> | null = null;

  const lookUp = async (name: string): Promise<void> => {
    const giveUp = new AbortController();
    try {
      const found = await Promise.race([
        resolve(name),
        sleep(LOOKUP_TIMEOUT_MS, null, { signal: giveUp.signal }).catch(() => null),
      ]);
      // null: timed out, so the last answer stands
      if (found !== null) proxies = new Set(found.map(unmapped));
    } catch (error) {
      // no such name empties the set; any other failure keeps the last answer
      const code = (error as { code?: unknown } | null)?.code;
      if (typeof code === 'string' && NO_SUCH_NAME.has(code)) proxies = new Set();
    } finally {
      giveUp.abort();
      lookedUpAt = now();
      pending = null;
    }
  };

  const refresh = async (): Promise<void> => {
    if (host === undefined || host === '') return;
    pending ??= lookUp(host);
    await pending;
  };

  return {
    keyOf: (peer, forwardedFor) => {
      // not awaited, so the request is not held up; refresh never rejects
      if (now() - lookedUpAt >= LOOKUP_EVERY_MS) refresh().catch(() => undefined);
      return rateLimitKey(peer, forwardedFor, proxies);
    },
    refresh,
  };
};
