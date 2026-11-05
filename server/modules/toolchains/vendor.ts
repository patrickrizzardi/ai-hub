import { ToolchainsError } from './errors';

/*
 * How the hub talks to a toolchain's vendor: a plain fetch from the hub's own container, never
 * through an agent's egress proxy (that proxy belongs to one launch and has no listener the hub
 * could use; .claude/spikes/toolchains-findings.md §4).
 *
 * Every address, the first one and every redirect, must be on one of the definition's origins
 * (scheme, host and port, compared exactly). A redirect is followed by hand, so a vendor can send
 * the hub only where its definition already allows, and at most MAX_REDIRECTS times. The catalog's
 * origins are all HTTPS (registry.ts refuses any other), so this is HTTPS only for every real
 * toolchain; a test's fake vendor is plain HTTP on 127.0.0.1 and passes its own origins.
 *
 * A body the caller reads as text or JSON is capped at MAX_METADATA_BYTES (the largest vendor list,
 * Go's every-release JSON, was 2.26 MB on 2026-11-05), refused by its declared length before a byte
 * is read or cut off once it passes it. A body nobody reads is cancelled.
 */

export const MAX_REDIRECTS = 5;

export const MAX_METADATA_BYTES = 8 * 1024 * 1024;

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

export interface VendorRequest {
  method?: 'GET' | 'HEAD';
  signal: AbortSignal;
}

// Lets a body go unread; one already read or gone is no error.
export const discard = async (answer: Response): Promise<void> => {
  await answer.body?.cancel().catch(() => undefined);
};

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

// One request, no redirect followed; no answer at all is ToolchainsError vendorFailed.
const send = async (
  label: string,
  at: URL,
  method: 'GET' | 'HEAD',
  signal: AbortSignal,
): Promise<Response> => {
  try {
    return await fetch(at, { method, redirect: 'manual', signal });
  } catch (error) {
    throw new ToolchainsError(
      `${label}'s vendor at ${at.origin} did not answer: ${reasonOf(error)}`,
      'conflict',
      'vendorFailed',
    );
  }
};

/*
 * The vendor's answer to `url`, redirects within `origins` followed. Throws ToolchainsError
 * hostRefused for an address or a redirect elsewhere, vendorFailed for no answer (the signal's
 * deadline included), a redirect without a Location, or too many redirects. Any other status is the
 * caller's to read.
 */
export const vendorFetch = async (
  label: string,
  origins: ReadonlyArray<string>,
  url: string,
  { method = 'GET', signal }: VendorRequest,
): Promise<Response> => {
  let at = new URL(url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (!origins.includes(at.origin)) {
      throw new ToolchainsError(
        `${label} downloads only from ${origins.join(', ')}; it was sent to ${at.origin}`,
        'conflict',
        'hostRefused',
      );
    }
    const answer = await send(label, at, method, signal);
    if (!REDIRECTS.has(answer.status)) return answer;
    const location = answer.headers.get('location');
    await discard(answer);
    if (location === null) {
      throw new ToolchainsError(
        `${label}'s vendor at ${at.origin} redirected without saying where`,
        'conflict',
        'vendorFailed',
      );
    }
    at = new URL(location, at);
  }
  throw new ToolchainsError(
    `${label}'s vendor redirected more than ${MAX_REDIRECTS} times`,
    'conflict',
    'vendorFailed',
  );
};

/*
 * A body of at most MAX_METADATA_BYTES as text, or null for a larger one. The caller has checked
 * the status.
 */
export const cappedText = async (answer: Response): Promise<string | null> => {
  if (Number(answer.headers.get('content-length') ?? 0) > MAX_METADATA_BYTES) {
    await discard(answer);
    return null;
  }
  const reader = (answer.body as ReadableStream<Uint8Array> | null)?.getReader();
  if (reader === undefined) return '';
  const chunks: Array<Uint8Array> = [];
  let size = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    size += chunk.value.byteLength;
    if (size > MAX_METADATA_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(chunk.value);
  }
  return Buffer.concat(chunks).toString('utf8');
};

/*
 * What a definition's release step reads its vendor's lists and checksums with: GET only, the
 * definition's origins only, 200 only, capped. A 404 throws ToolchainsError notFound (the vendor
 * has no such file); any other failure throws vendorFailed.
 */
export interface VendorGet {
  text: (url: string) => Promise<string>;
  json: (url: string) => Promise<unknown>;
}

export const vendorGet = (
  label: string,
  origins: ReadonlyArray<string>,
  timeoutMs: number,
): VendorGet => {
  const text = async (url: string): Promise<string> => {
    const answer = await vendorFetch(label, origins, url, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (answer.status !== 200) {
      await discard(answer);
      throw new ToolchainsError(
        `${label}'s vendor answered ${answer.status} for ${url}`,
        answer.status === 404 ? 'notFound' : 'conflict',
        'vendorFailed',
      );
    }
    const body = await cappedText(answer).catch((error: unknown) => {
      throw new ToolchainsError(
        `${label}'s vendor stopped answering for ${url}: ${reasonOf(error)}`,
        'conflict',
        'vendorFailed',
      );
    });
    if (body === null) {
      throw new ToolchainsError(
        `${label}'s vendor answered more than ${MAX_METADATA_BYTES} bytes for ${url}`,
        'conflict',
        'vendorFailed',
      );
    }
    return body;
  };
  return {
    text,
    json: async (url) => {
      const body = await text(url);
      try {
        return JSON.parse(body) as unknown;
      } catch {
        throw new ToolchainsError(
          `${label}'s vendor answered ${url} with something that is not JSON`,
          'conflict',
          'vendorFailed',
        );
      }
    },
  };
};
