import { createPublicKey, verify } from 'node:crypto';
import type { JsonWebKeyInput, KeyObject } from 'node:crypto';

export type AccessVerdict =
  | { ok: true; email: string }
  | { ok: false; reason: 'unauthenticated' | 'unavailable'; detail: string };

export interface AccessVerifier {
  verify: (token: string | null) => Promise<AccessVerdict>;
}

export interface AccessVerifierOptions {
  teamDomain: string;
  audience: string;
  certsUrl?: string;
  now?: () => number;
  fetchCerts?: (url: string) => Promise<unknown>;
}

const KEY_LIFETIME_MS = 60 * 60 * 1000;
const REFETCH_MIN_GAP_MS = 60 * 1000;
const CLOCK_TOLERANCE_SECONDS = 30;
const CERTS_TIMEOUT_MS = 5000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const decodeJson = (segment: string): Record<string, unknown> | null => {
  try {
    const value: unknown = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
};

const fetchCertsOverHttp = async (url: string): Promise<unknown> => {
  const response = await fetch(url, { signal: AbortSignal.timeout(CERTS_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`The certs answered ${response.status}`);
  return response.json();
};

const keysFrom = (body: unknown): Map<string, KeyObject> => {
  const keys = new Map<string, KeyObject>();
  const listed = isRecord(body) ? body['keys'] : null;
  if (!Array.isArray(listed)) throw new Error('The certs have no keys list');
  for (const entry of listed) {
    if (!isRecord(entry) || entry['kty'] !== 'RSA' || typeof entry['kid'] !== 'string') continue;
    keys.set(entry['kid'], createPublicKey({ key: entry, format: 'jwk' } as JsonWebKeyInput));
  }
  return keys;
};

const unauthenticated = (detail: string): AccessVerdict => ({
  ok: false,
  reason: 'unauthenticated',
  detail,
});

export const createAccessVerifier = (options: AccessVerifierOptions): AccessVerifier => {
  const { teamDomain, audience } = options;
  const certsUrl = options.certsUrl ?? `https://${teamDomain}/cdn-cgi/access/certs`;
  const issuer = `https://${teamDomain}`;
  const now = options.now ?? Date.now;
  const fetchCerts = options.fetchCerts ?? fetchCertsOverHttp;
  let keys = new Map<string, KeyObject>();
  let fetchedAt: number | null = null;
  let refreshing: Promise<void> | null = null;

  const refresh = async (): Promise<void> => {
    refreshing ??= (async () => {
      try {
        keys = keysFrom(await fetchCerts(certsUrl));
      } finally {
        fetchedAt = now();
        refreshing = null;
      }
    })();
    await refreshing;
  };

  const mayRefresh = (): boolean =>
    fetchedAt === null ||
    now() - fetchedAt >= REFETCH_MIN_GAP_MS ||
    now() - fetchedAt >= KEY_LIFETIME_MS;

  const keyFor = async (keyId: string): Promise<KeyObject | null> => {
    const known = keys.get(keyId);
    if (known !== undefined && fetchedAt !== null && now() - fetchedAt < KEY_LIFETIME_MS) {
      return known;
    }
    if (mayRefresh()) await refresh();
    return keys.get(keyId) ?? null;
  };

  const claimsProblem = (claims: Record<string, unknown>): string | null => {
    const nowSeconds = now() / 1000;
    const { iss, aud, exp, nbf, email } = claims;
    if (iss !== issuer) return 'The token is from another issuer';
    const audiences = Array.isArray(aud) ? aud : [aud];
    if (!audiences.includes(audience)) return 'The token is for another application';
    if (typeof exp !== 'number' || exp + CLOCK_TOLERANCE_SECONDS <= nowSeconds) {
      return 'The token has expired';
    }
    if (
      nbf !== undefined &&
      (typeof nbf !== 'number' || nbf - CLOCK_TOLERANCE_SECONDS > nowSeconds)
    ) {
      return 'The token is not valid yet';
    }
    if (typeof email !== 'string' || email === '') return 'The token carries no email';
    return null;
  };

  return {
    verify: async (token) => {
      if (token === null || token === '') return unauthenticated('No Access token');
      const parts = token.split('.');
      const [headerPart, claimsPart, signaturePart] = parts;
      if (
        parts.length !== 3 ||
        headerPart === undefined ||
        claimsPart === undefined ||
        signaturePart === undefined
      ) {
        return unauthenticated('The Access token is malformed');
      }
      const header = decodeJson(headerPart);
      const claims = decodeJson(claimsPart);
      if (header === null || claims === null)
        return unauthenticated('The Access token is malformed');
      if (header['alg'] !== 'RS256' || typeof header['kid'] !== 'string') {
        return unauthenticated('The Access token is not signed with RS256');
      }
      let key: KeyObject | null;
      try {
        key = await keyFor(header['kid']);
      } catch (error) {
        console.error('Fetching the Access certs failed', error);
        return { ok: false, reason: 'unavailable', detail: 'The Access keys could not be fetched' };
      }
      if (key === null) return unauthenticated('The Access token is signed with an unknown key');
      const signatureMatches = verify(
        'sha256',
        Buffer.from(`${headerPart}.${claimsPart}`),
        key,
        Buffer.from(signaturePart, 'base64url'),
      );
      if (!signatureMatches) return unauthenticated('The Access token signature is wrong');
      const problem = claimsProblem(claims);
      if (problem !== null) return unauthenticated(problem);
      return { ok: true, email: String(claims['email']).toLowerCase() };
    },
  };
};
