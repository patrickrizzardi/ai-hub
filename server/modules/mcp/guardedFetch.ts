import { isIP } from 'node:net';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { classifyAddress, defaultResolve } from '../sandbox';
import type { AddressClass, Resolve } from '../sandbox';

const BLOCKED_REASON: Partial<Record<AddressClass, string>> = {
  loopback: "the hub host's own loopback address",
  'link-local': 'a link-local address (the cloud metadata range)',
  unspecified: 'the unspecified address, which connects to the hub host itself',
};

const MAX_REDIRECTS = 5;
const NO_ADDRESSES: ReadonlySet<string> = new Set();

export class AddressRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AddressRefusedError';
  }
}

const bareHost = (hostname: string): string =>
  hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;

const isLocalhostName = (name: string): boolean => {
  const bare = name.toLowerCase().replace(/\.$/, '');
  return bare === 'localhost' || bare.endsWith('.localhost');
};

const addressRefusal = (host: string, address: string): string | null => {
  const reason = BLOCKED_REASON[classifyAddress(address, NO_ADDRESSES)];
  return reason === undefined ? null : `${host} is ${reason}`;
};

export const literalAddressRefusal = (url: string): string | null => {
  const parsed = URL.parse(url);
  if (parsed === null) return null;
  const host = bareHost(parsed.hostname);
  if (isLocalhostName(host)) return `${host} is the hub host itself`;
  return isIP(host) === 0 ? null : addressRefusal(host, host);
};

const pinnedAddress = async (host: string, resolve: Resolve): Promise<string> => {
  if (isLocalhostName(host)) throw new AddressRefusedError(`${host} is the hub host itself`);
  const addresses = await resolve(host);
  const [first] = addresses;
  if (first === undefined) throw new TypeError(`${host} did not resolve to any address`);
  for (const address of addresses) {
    const refusal = addressRefusal(host, address);
    if (refusal !== null) throw new AddressRefusedError(`${refusal} (${address})`);
  }
  return first;
};

const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

const nextHop = (init: RequestInit, status: number, from: URL, to: URL): RequestInit => {
  const headers = new Headers(init.headers);
  if (from.origin !== to.origin) {
    headers.delete('authorization');
    headers.delete('cookie');
  }
  const toGet = status === 303 || ((status === 301 || status === 302) && init.method === 'POST');
  if (!toGet) return { ...init, headers };
  headers.delete('content-type');
  headers.delete('content-length');
  const { body: _body, ...rest } = init;
  return { ...rest, method: 'GET', headers };
};

const requestTo = async (
  url: URL,
  init: RequestInit,
  base: FetchLike,
  resolve: Resolve,
): Promise<Response> => {
  const host = bareHost(url.hostname);
  if (isIP(host) !== 0) {
    const refusal = addressRefusal(host, host);
    if (refusal !== null) throw new AddressRefusedError(refusal);
    return base(url, { ...init, redirect: 'manual' });
  }
  const address = await pinnedAddress(host, resolve);
  const pinned = new URL(url);
  pinned.hostname = isIP(address) === 6 ? `[${address}]` : address;
  const headers = new Headers(init.headers);
  headers.set('host', url.host);
  return base(pinned, {
    ...init,
    headers,
    redirect: 'manual',
    tls: { serverName: host },
  } as RequestInit);
};

export const guardedFetch =
  (base: FetchLike, resolve: Resolve = defaultResolve): FetchLike =>
  async (input, init) => {
    const policy = init?.redirect ?? 'follow';
    let url = new URL(input);
    let hopInit: RequestInit = init ?? {};
    for (let hops = 0; ; hops += 1) {
      const response = await requestTo(url, hopInit, base, resolve);
      const location = response.headers.get('location');
      if (!REDIRECT_STATUSES.has(response.status) || location === null || policy === 'manual') {
        return response;
      }
      if (policy === 'error') {
        throw new TypeError(`${url.origin} answered with a redirect, which is not followed`);
      }
      if (hops >= MAX_REDIRECTS) {
        throw new TypeError(`more than ${MAX_REDIRECTS} redirects from ${input.toString()}`);
      }
      const target = new URL(location, url);
      hopInit = nextHop(hopInit, response.status, url, target);
      await response.body?.cancel();
      url = target;
    }
  };
