import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { AccessVerifier } from './access';
import { LINK_ID_PATTERN, parseSnapshot, snapshotFileName } from './snapshot';
import type { ShareSnapshot } from './snapshot';

export interface ServeOptions {
  dataDirectory: string;
  verifier: AccessVerifier | null;
  now?: () => number;
}

const PATH_PATTERN =
  /^\/(?<prefix>[se])\/(?<linkId>[A-Za-z0-9_-]{22})(?:\/(?<frame>[0-9]{1,3}))?\/?$/u;
const ACCESS_JWT_HEADER = 'cf-access-jwt-assertion';
const INDEX_POLICY = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'";
const PREFIX_ACCESS = { s: 'public', e: 'email' } as const;

const htmlEscape = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const securityHeaders = (policy: string): Record<string, string> => ({
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': `${policy}; sandbox allow-scripts`,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow',
});

const refusal = (status: number, text: string): Response =>
  new Response(text, {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });

const notFound = (): Response => refusal(404, 'Not found');

const indexPage = (snapshot: ShareSnapshot, prefix: string): string => {
  const items = snapshot.frames
    .map(
      (frame, position) =>
        `<li><a href="/${prefix}/${snapshot.linkId}/${position + 1}">${htmlEscape(frame.label)}</a></li>`,
    )
    .join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${htmlEscape(snapshot.title)}</title></head><body><h1>${htmlEscape(snapshot.title)}</h1><ul>${items}</ul></body></html>`;
};

const readSnapshotFile = async (
  dataDirectory: string,
  linkId: string,
): Promise<ShareSnapshot | null> => {
  const file = join(dataDirectory, snapshotFileName(linkId));
  try {
    await stat(file);
  } catch {
    return null;
  }
  return parseSnapshot(await readFile(file, 'utf8'));
};

interface Route {
  prefix: 's' | 'e';
  linkId: string;
  frame: string | undefined;
}

const routeOf = (request: Request): Route | null => {
  const { prefix, linkId, frame } = PATH_PATTERN.exec(new URL(request.url).pathname)?.groups ?? {};
  if (prefix !== 's' && prefix !== 'e') return null;
  if (linkId === undefined || !LINK_ID_PATTERN.test(linkId)) return null;
  return { prefix, linkId, frame };
};

const emailRefusal = async (
  snapshot: ShareSnapshot,
  verifier: AccessVerifier | null,
  request: Request,
): Promise<Response | null> => {
  if (verifier === null) return refusal(503, 'Email shares are not set up');
  const verdict = await verifier.verify(request.headers.get(ACCESS_JWT_HEADER));
  if (!verdict.ok) {
    return verdict.reason === 'unavailable'
      ? refusal(503, verdict.detail)
      : refusal(401, verdict.detail);
  }
  if (!snapshot.emails.includes(verdict.email)) {
    return refusal(403, 'This email is not on the list for this share');
  }
  return null;
};

const pageResponse = (request: Request, snapshot: ShareSnapshot, route: Route): Response => {
  const { frames } = snapshot;
  const only = frames.length === 1 ? frames[0] : undefined;
  if (route.frame === undefined && only === undefined) {
    return new Response(indexPage(snapshot, route.prefix), {
      headers: securityHeaders(INDEX_POLICY),
    });
  }
  const chosen = route.frame === undefined ? only : frames[Number(route.frame) - 1];
  if (chosen === undefined) return notFound();
  return new Response(request.method === 'HEAD' ? null : chosen.html, {
    headers: securityHeaders(chosen.contentSecurityPolicy),
  });
};

export const createShareHandler =
  (options: ServeOptions) =>
  async (request: Request): Promise<Response> => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return refusal(405, 'Method not allowed');
    }
    const route = routeOf(request);
    if (route === null) return notFound();
    const snapshot = await readSnapshotFile(options.dataDirectory, route.linkId);
    if (snapshot === null || snapshot.linkId !== route.linkId) return notFound();
    if (snapshot.access !== PREFIX_ACCESS[route.prefix]) return notFound();
    const nowMs = (options.now ?? Date.now)();
    if (snapshot.expiresAt !== null && Date.parse(snapshot.expiresAt) <= nowMs) return notFound();
    if (snapshot.access === 'email') {
      const refused = await emailRefusal(snapshot, options.verifier, request);
      if (refused !== null) return refused;
    }
    return pageResponse(request, snapshot, route);
  };
