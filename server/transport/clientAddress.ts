import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

/*
 * The address the rate limiters count a request under (app.ts, the global limit; http/auth.ts, the
 * sign-in and password limits).
 *
 * The hub is reached three ways. On its loopback-published port the socket peer is the caller, or
 * Docker's port proxy on this machine. Through the LAN front door (compose.yml `caddy`, docs/lan.md)
 * every request's socket peer is Caddy's container, so keyed on the peer alone everyone on the LAN
 * would share one budget, and ten wrong passwords from anyone would lock everyone out of signing in
 * for a minute. Through the Cloudflare tunnel the request goes Cloudflare, `hub-tunnel` (the
 * cloudflared connector), Caddy, hub: the socket peer is Caddy again.
 *
 * So a request whose socket peer is the trusted proxy counts under the last address in its
 * X-Forwarded-For, the one the proxy wrote: Caddy trusts no proxy in front of itself, so it replaces
 * any X-Forwarded-For a client sends with the address it was connected from. From any other peer the
 * header is ignored and the peer counts, so no client can pick its own budget by sending the header.
 * A header from the proxy that does not end in an IP address counts under the proxy.
 *
 * When that address is one of the tunnel connector's, the request is tunnel traffic, and the client
 * is the one address in CF-Connecting-IP, which Cloudflare's edge sets from the connection it took.
 * A header that is not one IP address counts under the connector. From any other address the header
 * is ignored, so a LAN client's own CF-Connecting-IP counts for nothing: its own address is what
 * Caddy wrote last. This is the only place that reads these headers: the library's own reading is
 * off (app.ts, ipSecurity).
 *
 * Both are named, not numbered (HUB_TRUSTED_PROXY_HOST, `caddy` in compose.yml; TUNNEL_CONNECTOR_HOST
 * in app.ts): a container's address can change when it is recreated, so a name is looked up again
 * once its last lookup is LOOKUP_EVERY_MS old, on the next request and without holding it up. A
 * lookup that answers replaces the trusted set; one that says the name does not exist (the
 * container not running) or has no address empties it, so nothing is trusted. A lookup that fails
 * any other way, or takes longer than LOOKUP_TIMEOUT_MS, keeps the set the last answer gave: a
 * passing DNS hiccup does not count every client as the proxy. Before the first answer nothing is
 * trusted.
 *
 * IPv6 addresses are not masked to a prefix as the library's default key masks them: a tunnel
 * visitor may come over IPv6, but sits behind Cloudflare Access.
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

export type RequestHeaders = Readonly<Record<string, string | undefined>>;

export interface TrustedAddresses {
  frontDoor: ReadonlySet<string>;
  connector: ReadonlySet<string>;
}

const singleAddress = (value: string | undefined): string | undefined => {
  const trimmed = (value ?? '').trim();
  return isIP(trimmed) === 0 ? undefined : unmapped(trimmed);
};

export const rateLimitKey = (
  peer: string,
  headers: RequestHeaders,
  { frontDoor, connector }: TrustedAddresses,
): string => {
  const from = unmapped(peer);
  if (!frontDoor.has(from)) return from;
  const connectedFrom = singleAddress(headers['x-forwarded-for']?.split(',').at(-1)) ?? from;
  if (!connector.has(connectedFrom)) return connectedFrom;
  return singleAddress(headers['cf-connecting-ip']) ?? connectedFrom;
};

export interface TrustedProxyHosts {
  frontDoor: string | undefined;
  connector: string | undefined;
}

export interface TrustedProxy {
  keyOf: (peer: string, headers: RequestHeaders) => string;
  refresh: () => Promise<void>;
}

export interface TrustedProxyOptions {
  now?: () => number;
  resolve?: Resolve;
}

interface WatchedName {
  addresses: () => ReadonlySet<string>;
  refreshIfDue: () => void;
  refresh: () => Promise<void>;
}

const watchName = (
  host: string | undefined,
  { now = Date.now, resolve = resolveWithDns }: TrustedProxyOptions,
): WatchedName => {
  let addresses: ReadonlySet<string> = new Set();
  let lookedUpAt = Number.NEGATIVE_INFINITY;
  let pending: Promise<void> | null = null;

  const lookUp = async (name: string): Promise<void> => {
    const giveUp = new AbortController();
    try {
      const found = await Promise.race([
        resolve(name),
        sleep(LOOKUP_TIMEOUT_MS, null, { signal: giveUp.signal }).catch(() => null),
      ]);
      if (found !== null) addresses = new Set(found.map(unmapped));
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (typeof code === 'string' && NO_SUCH_NAME.has(code)) addresses = new Set();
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
    addresses: () => addresses,
    refreshIfDue: () => {
      if (now() - lookedUpAt >= LOOKUP_EVERY_MS) refresh().catch(() => undefined);
    },
    refresh,
  };
};

export const trustedProxy = (
  { frontDoor, connector }: TrustedProxyHosts,
  options: TrustedProxyOptions = {},
): TrustedProxy => {
  const names = {
    frontDoor: watchName(frontDoor, options),
    connector: watchName(connector, options),
  };
  return {
    keyOf: (peer, headers) => {
      names.frontDoor.refreshIfDue();
      names.connector.refreshIfDue();
      return rateLimitKey(peer, headers, {
        frontDoor: names.frontDoor.addresses(),
        connector: names.connector.addresses(),
      });
    },
    refresh: async () => {
      await Promise.all([names.frontDoor.refresh(), names.connector.refresh()]);
    },
  };
};
