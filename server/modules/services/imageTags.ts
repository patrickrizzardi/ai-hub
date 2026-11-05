import { IMAGE_TAG } from './registry';

/*
 * Whether an image tag exists on its registry, for the settings update that adds an allowed version
 * (settings.ts): a version the owner types is a tag of the service's official image, and one that
 * does not exist would only fail at the first start that pulls it.
 *
 * The Distribution API's anonymous pull flow: GET /v2/ on the registry; a 401 names a Bearer token
 * realm (and the registry's service name) in WWW-Authenticate; the realm gives an anonymous token for
 * `repository:<path>:pull`; HEAD /v2/<path>/manifests/<tag> with that token, accepting the OCI and
 * Docker manifest and index types, answers 200 when the tag exists and 404 when it does not.
 * Anything else (no answer within the deadline, a 429, a 5xx, a redirect, a realm on a host the
 * registry does not list, a token answer over 64 KB) is `unverified`: the version is still saved,
 * and pulled at its first use. No body is read past 64 KB, and every body the lookup does not read
 * is cancelled, so a registry cannot make the hub hold a large answer.
 *
 * Every host is fixed: the registry's URL and the hosts its realm may be on come from the service's
 * definition, never from what the owner typed, and the tag reaches the path only once it passes the
 * tag grammar. No redirect is followed, so a realm or a registry cannot send the hub elsewhere. An
 * answer is kept a while: a tag that exists for 10 minutes, one that does not for 1 minute (a tag
 * pushed just now shows within it); `unverified` is never kept. Expired answers go at the next
 * check, at most 512 are kept (the oldest goes first), and checks of one tag while its lookup is
 * under way share it, since the dialog checks as the owner types.
 *
 * useTagCheckerForTests, at the end, is for the test harness alone.
 */

// Where a service's official image lives, as its definition declares it.
export interface ImageRegistry {
  // the registry's API: https://registry-1.docker.io (a test's fake is http://127.0.0.1:<port>)
  url: string;
  // what the owner reads it as: "Docker Hub"
  label: string;
  // the image's path on the registry: library/postgres
  repository: string;
  // the hosts (with a port where not the default) the token realm may be on: the registry's own
  // auth host; a realm anywhere else is refused
  authHosts: ReadonlyArray<string>;
}

export type TagState = 'exists' | 'notFound' | 'unverified';

export interface TagChecker {
  // throws for a tag that is not one (the caller checks first); never throws for the registry
  check: (registry: ImageRegistry, tag: string) => Promise<TagState>;
}

const ACCEPT = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(', ');

const EXISTS_MS = 10 * 60_000;
const NOT_FOUND_MS = 60_000;
const TIMEOUT_MS = 5000;
const MAX_BODY_BYTES = 64 * 1024;
const MAX_KEPT = 512;

// Lets a body go unread; one already read or gone is no error.
const discard = async (answer: Response): Promise<void> => {
  await answer.body?.cancel().catch(() => undefined);
};

// A JSON body of at most MAX_BODY_BYTES, or null for a larger one (refused by its declared length
// before a byte is read, or cut off once it passes it) or one that is not JSON.
const cappedJson = async (answer: Response): Promise<unknown> => {
  if (Number(answer.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) {
    await discard(answer);
    return null;
  }
  const reader = (answer.body as ReadableStream<Uint8Array> | null)?.getReader();
  if (reader === undefined) return null;
  const chunks: Array<Uint8Array> = [];
  let size = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    const { value } = chunk;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    return null;
  }
};

// A WWW-Authenticate Bearer challenge's realm and service, or null for any other.
export const bearerChallenge = (
  header: string | null,
): { realm: string; service: string | null } | null => {
  const params = /^\s*Bearer\s+(.+)$/i.exec(header ?? '')?.[1];
  if (params === undefined) return null;
  const fields = new Map(
    [...params.matchAll(/([A-Za-z]+)="([^"]*)"/g)].map(([, key = '', value = '']) => [
      key.toLowerCase(),
      value,
    ]),
  );
  const realm = fields.get('realm');
  return realm === undefined ? null : { realm, service: fields.get('service') ?? null };
};

type Send = (url: URL, init: RequestInit) => Promise<Response>;

// The anonymous pull token's header for the repository, {} when the registry asks for none, or null
// when it cannot be had (the realm refused, the token not given).
const tokenFor = async (
  registry: ImageRegistry,
  ping: Response,
  send: Send,
): Promise<Record<string, string> | null> => {
  if (ping.status === 200) return {};
  if (ping.status !== 401) return null;
  const challenge = bearerChallenge(ping.headers.get('www-authenticate'));
  if (challenge === null) return null;
  const realm = new URL(challenge.realm);
  if (
    realm.protocol !== new URL(registry.url).protocol ||
    !registry.authHosts.includes(realm.host)
  ) {
    console.warn(
      `${registry.label}'s token realm is on ${JSON.stringify(realm.host)}, which it does not list; the tag was not checked`,
    );
    return null;
  }
  realm.searchParams.set('scope', `repository:${registry.repository}:pull`);
  if (challenge.service !== null) realm.searchParams.set('service', challenge.service);
  const answer = await send(realm, { method: 'GET' });
  if (answer.status !== 200) {
    await discard(answer);
    return null;
  }
  const body = await cappedJson(answer);
  if (typeof body !== 'object' || body === null) return null;
  // Docker Hub answers `token`; the OAuth form some registries use is `access_token`
  const { token, access_token: accessToken } = body as { token?: unknown; access_token?: unknown };
  const found = token ?? accessToken;
  return typeof found === 'string' && found !== '' ? { authorization: `Bearer ${found}` } : null;
};

const lookup = async (registry: ImageRegistry, tag: string, send: Send): Promise<TagState> => {
  const base = new URL(registry.url);
  const ping = await send(new URL('/v2/', base), { method: 'GET' });
  // the ping's body let go whether the token step answers or throws
  const auth = await tokenFor(registry, ping, send).then(
    async (found) => {
      await discard(ping);
      return found;
    },
    async (error: unknown) => {
      await discard(ping);
      throw error;
    },
  );
  if (auth === null) return 'unverified';
  const manifest = await send(new URL(`/v2/${registry.repository}/manifests/${tag}`, base), {
    method: 'HEAD',
    headers: { accept: ACCEPT, ...auth },
  });
  // a HEAD answers no body; one that does is not read
  await discard(manifest);
  if (manifest.status === 200) return 'exists';
  if (manifest.status === 404) return 'notFound';
  return 'unverified';
};

export const createTagChecker = ({
  fetch: request = fetch,
  now = Date.now,
  timeoutMs = TIMEOUT_MS,
}: {
  fetch?: (input: URL, init: RequestInit) => Promise<Response>;
  now?: () => number;
  timeoutMs?: number;
} = {}): TagChecker => {
  const kept = new Map<string, { state: TagState; until: number }>();
  const pending = new Map<string, Promise<TagState>>();
  const keep = (key: string, state: TagState): void => {
    if (state === 'unverified') return;
    // insertion order is age: the oldest goes first
    kept.delete(key);
    if (kept.size >= MAX_KEPT) kept.delete(kept.keys().next().value ?? '');
    kept.set(key, { state, until: now() + (state === 'exists' ? EXISTS_MS : NOT_FOUND_MS) });
  };
  return {
    check: async (registry, tag) => {
      if (!IMAGE_TAG.test(tag)) throw new Error(`"${tag}" is not an image tag`);
      const at = now();
      for (const [key, { until }] of kept) if (until <= at) kept.delete(key);
      const key = `${registry.url} ${registry.repository}:${tag}`;
      const found = kept.get(key);
      if (found !== undefined) return found.state;
      const running = pending.get(key);
      if (running !== undefined) return running;
      // one deadline for the whole lookup, and no redirect followed
      const signal = AbortSignal.timeout(timeoutMs);
      const send: Send = async (url, init) => request(url, { ...init, redirect: 'manual', signal });
      const looked = lookup(registry, tag, send)
        .catch((): TagState => 'unverified')
        .then((state) => {
          keep(key, state);
          return state;
        })
        .finally(() => pending.delete(key));
      pending.set(key, looked);
      return looked;
    },
  };
};

let checker: TagChecker | null = null;

// The hub's one checker, made on first use, so its answers are kept across updates.
export const tagChecker = (): TagChecker => {
  checker ??= createTagChecker();
  return checker;
};

/*
 * Test-only, for the harness: the checker every settings update uses from here on. The suite
 * reaches no registry (harness.ts gives one whose network is closed); a test that checks tags passes
 * its own. Nothing in the hub calls it.
 */
export const useTagCheckerForTests = (next: TagChecker): void => {
  checker = next;
};
