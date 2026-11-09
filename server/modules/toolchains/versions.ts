import type { ToolchainDefinition } from './definition';
import { ToolchainsError } from './errors';
import { cappedText, discard, vendorFetch } from './vendor';

/*
 * Whether a version exists at its vendor, for the settings update that adds an allowed version
 * (phase 2): a version the owner types would otherwise fail only at its first install. The
 * definition's versionSource says where to ask and how to read the answer (definition.ts).
 *
 *  - found: the vendor lists it for linux x86_64
 *  - notFound: the vendor answered and does not list it (a 404 for its address, or a list without
 *    it), or the definition pins its own versions and does not carry this one (Blender's,
 *    Inkscape's: definition.ts VersionSource.carried), which it answers without asking
 *  - unverified: the vendor could not be asked (no answer within 5 seconds, a 403 or 429, which is
 *    how GitHub's API says its 60 calls an hour are spent, a 5xx, a redirect to a host the
 *    definition does not list, an answer that is not JSON or is over 8 MB); the version is still
 *    saved, and its install says whether it exists
 *
 * Every host is the definition's, and a redirect is followed only within them (vendor.ts). An
 * answer is kept a while: a version found for 10 minutes; an address's whole answer for 1 minute,
 * so a version released within the minute shows once it passes, and every version that address
 * lists is answered from it meanwhile (Go's and Node's lists, a Python release tag's assets: one
 * call to GitHub's API answers every CPython version of that tag). `unverified` is never kept.
 * Expired answers go at the next check, at most 512 of each are kept (the oldest goes first), and
 * checks of one address while its lookup is under way share it, since the dialog checks as the owner
 * types.
 */

export type VersionState = 'found' | 'notFound' | 'unverified';

export interface VersionChecker {
  // throws ToolchainsError versionInvalid for a version not in the definition's form (the caller
  // checks first); never throws for the vendor
  check: (definition: ToolchainDefinition, version: string) => Promise<VersionState>;
}

const FOUND_MS = 10 * 60_000;
const ANSWER_MS = 60_000;
const TIMEOUT_MS = 5000;
const MAX_KEPT = 512;

// What an address answered: the versions it lists, or null when it could not be asked.
type Listing = ReadonlySet<string> | null;

const ask = async (
  definition: ToolchainDefinition,
  version: string,
  signal: AbortSignal,
): Promise<Listing> => {
  const source = definition.versionSource;
  const answer = await vendorFetch(definition.label, definition.origins, source.url(version), {
    method: source.method,
    signal,
  });
  if (answer.status === 404) {
    await discard(answer);
    return new Set();
  }
  if (answer.status !== 200) {
    await discard(answer);
    return null;
  }
  if (source.method === 'HEAD') {
    await discard(answer);
    return new Set([version]);
  }
  const body = await cappedText(answer);
  if (body === null) return null;
  try {
    return new Set(source.listed(JSON.parse(body) as unknown));
  } catch {
    return null;
  }
};

interface Kept<T> {
  get: (key: string) => T | undefined;
  set: (key: string, value: T, forMs: number) => void;
}

// A map of at most MAX_KEPT entries that forgets the oldest first and what has expired.
const kept = <T>(now: () => number): Kept<T> => {
  const entries = new Map<string, { value: T; until: number }>();
  return {
    get: (key: string): T | undefined => {
      const at = now();
      for (const [old, { until }] of entries) if (until <= at) entries.delete(old);
      return entries.get(key)?.value;
    },
    set: (key: string, value: T, forMs: number): void => {
      entries.delete(key);
      if (entries.size >= MAX_KEPT) entries.delete(entries.keys().next().value ?? '');
      entries.set(key, { value, until: now() + forMs });
    },
  };
};

export const createVersionChecker = ({
  now = Date.now,
  timeoutMs = TIMEOUT_MS,
}: {
  now?: () => number;
  timeoutMs?: number;
} = {}): VersionChecker => {
  const foundVersions = kept<true>(now);
  const answers = kept<ReadonlySet<string>>(now);
  const pending = new Map<string, Promise<Listing>>();

  const listing = async (definition: ToolchainDefinition, version: string): Promise<Listing> => {
    const key = `${definition.name} ${definition.versionSource.url(version)}`;
    const known = answers.get(key);
    if (known !== undefined) return known;
    const running = pending.get(key);
    if (running !== undefined) return running;
    const looked = ask(definition, version, AbortSignal.timeout(timeoutMs))
      .catch((error: unknown): Listing => {
        if (error instanceof ToolchainsError && error.code === 'hostRefused') {
          console.warn(`${error.message}; the version was not checked`);
        }
        return null;
      })
      .then((found) => {
        if (found !== null) answers.set(key, found, ANSWER_MS);
        return found;
      })
      .finally(() => pending.delete(key));
    pending.set(key, looked);
    return looked;
  };

  return {
    check: async (definition, version) => {
      if (!definition.versionPattern.test(version)) {
        throw new ToolchainsError(
          `"${version}" is not a ${definition.label} version`,
          'invalid',
          'versionInvalid',
        );
      }
      // a definition that pins its own versions answers for the others without asking
      if (definition.versionSource.carried?.(version) === false) return 'notFound';
      const key = `${definition.name} ${version}`;
      if (foundVersions.get(key) !== undefined) return 'found';
      const listed = await listing(definition, version);
      if (listed === null) return 'unverified';
      if (!listed.has(version)) return 'notFound';
      foundVersions.set(key, true, FOUND_MS);
      return 'found';
    },
  };
};

let checker: VersionChecker | null = null;

// The hub's one checker, made on first use, so its answers are kept across updates.
export const versionChecker = (): VersionChecker => {
  checker ??= createVersionChecker();
  return checker;
};
