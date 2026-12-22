import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { AccessVerifier } from './access';
import { LINK_ID_PATTERN, parseSnapshot, snapshotFileName } from './snapshot';
import type { ShareSnapshot } from './snapshot';
import { changeMark } from './markChanges';
import type { MarkEventKind } from './markEvents';
import { marksOfSnapshot, writeMark } from './marks';
import {
  DEAD_LINK_POLICY,
  VIEWER_MARKS_POLICY,
  VIEWER_POLICY,
  deadLinkPage,
  viewerPage,
} from './viewer';
import { withFrameReporter } from './viewerFrames';
import { guestVisitor, publicVisitor } from './visitor';
import type { Visitor } from './visitor';

export interface ServeOptions {
  dataDirectory: string;
  verifier: AccessVerifier | null;
  inboxDirectory?: string | null;
  now?: () => number;
}

const PATH_PATTERN =
  /^\/(?<prefix>[se])\/(?<linkId>[A-Za-z0-9_-]{22})(?:\/(?<frame>[0-9]{1,3})(?<raw>\/frame)?|\/(?<marks>marks)(?:\/(?<markId>[0-9a-f]{16}-[A-Za-z0-9_-]{22})(?<undelete>\/undelete)?)?)?\/?$/u;
const ACCESS_JWT_HEADER = 'cf-access-jwt-assertion';
const PREFIX_ACCESS = { s: 'public', e: 'email' } as const;

const securityHeaders = (policy: string, sandboxed: boolean): Record<string, string> => ({
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': sandboxed ? `${policy}; sandbox allow-scripts` : policy,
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

const notFound = (): Response =>
  new Response(deadLinkPage(), { status: 404, headers: securityHeaders(DEAD_LINK_POLICY, false) });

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
  raw: boolean;
  marks: boolean;
  markId: string | undefined;
  undelete: boolean;
}

const routeOf = (request: Request): Route | null => {
  const { prefix, linkId, frame, raw, marks, markId, undelete } =
    PATH_PATTERN.exec(new URL(request.url).pathname)?.groups ?? {};
  if (prefix !== 's' && prefix !== 'e') return null;
  if (linkId === undefined || !LINK_ID_PATTERN.test(linkId)) return null;
  return {
    prefix,
    linkId,
    frame,
    raw: raw !== undefined,
    marks: marks !== undefined,
    markId,
    undelete: undelete !== undefined,
  };
};

const changeOf = (request: Request, route: Route): MarkEventKind | null => {
  if (route.markId === undefined) return null;
  if (request.method === 'PATCH' && !route.undelete) return 'edit';
  if (request.method === 'DELETE' && !route.undelete) return 'delete';
  return request.method === 'POST' && route.undelete ? 'undelete' : null;
};

const emailRefusal = async (
  snapshot: ShareSnapshot,
  verifier: AccessVerifier | null,
  request: Request,
): Promise<{ refused: Response } | { email: string }> => {
  if (verifier === null) return { refused: refusal(503, 'Email shares are not set up') };
  const verdict = await verifier.verify(request.headers.get(ACCESS_JWT_HEADER));
  if (!verdict.ok) {
    return {
      refused:
        verdict.reason === 'unavailable'
          ? refusal(503, verdict.detail)
          : refusal(401, verdict.detail),
    };
  }
  if (!snapshot.emails.includes(verdict.email)) {
    return { refused: refusal(403, 'This email is not on the list for this share') };
  }
  return { email: verdict.email };
};

const pageResponse = (
  request: Request,
  snapshot: ShareSnapshot,
  route: Route,
  visitor: Visitor,
): Response => {
  const frameNumber = route.frame === undefined ? 1 : Number(route.frame);
  const chosen = snapshot.frames[frameNumber - 1];
  if (chosen === undefined) return notFound();
  const head = request.method === 'HEAD';
  if (route.raw) {
    const html = snapshot.marks.setting === 'hidden' ? null : withFrameReporter(chosen);
    return new Response(head ? null : (html ?? chosen.html), {
      headers: securityHeaders(chosen.contentSecurityPolicy, true),
    });
  }
  const policy = snapshot.marks.setting === 'hidden' ? VIEWER_POLICY : VIEWER_MARKS_POLICY;
  const viewerEmail = visitor.kind === 'verified' ? visitor.email : null;
  const identity = visitor.kind === 'verified' ? 'verified' : 'guest';
  return new Response(
    head ? null : viewerPage(snapshot, route.prefix, frameNumber, { email: viewerEmail, identity }),
    { headers: securityHeaders(policy, false) },
  );
};

const refusedRequest = (request: Request, route: Route | null): Response | null => {
  const isRead = request.method === 'GET' || request.method === 'HEAD';
  const isMarkWrite =
    request.method === 'POST' && route?.marks === true && route.markId === undefined;
  const isMarkChange = route !== null && changeOf(request, route) !== null;
  if (!isRead && !isMarkWrite && !isMarkChange) return refusal(405, 'Method not allowed');
  if (route === null || (isRead && route.markId !== undefined)) return notFound();
  return null;
};

const liveSnapshot = async (
  options: ServeOptions,
  route: Route,
  nowMs: number,
): Promise<ShareSnapshot | null> => {
  const snapshot = await readSnapshotFile(options.dataDirectory, route.linkId);
  if (snapshot === null || snapshot.linkId !== route.linkId) return null;
  if (snapshot.access !== PREFIX_ACCESS[route.prefix]) return null;
  if (snapshot.expiresAt !== null && Date.parse(snapshot.expiresAt) <= nowMs) return null;
  return snapshot;
};

interface MarkRequest {
  options: ServeOptions;
  request: Request;
  snapshot: ShareSnapshot;
  route: Route;
  visitor: Visitor;
  nowMs: number;
}

const markRequestResponse = async ({
  options,
  request,
  snapshot,
  route,
  visitor,
  nowMs,
}: MarkRequest): Promise<Response | null> => {
  const kind = changeOf(request, route);
  const isMarkWrite = request.method === 'POST' && route.marks && route.markId === undefined;
  if (kind === null && !isMarkWrite) return null;
  const write = {
    request,
    snapshot,
    visitor,
    inboxDirectory: options.inboxDirectory ?? null,
    nowMs,
  };
  return kind !== null && route.markId !== undefined
    ? changeMark({ ...write, kind, markId: route.markId })
    : writeMark(write);
};

export const createShareHandler =
  (options: ServeOptions) =>
  async (request: Request): Promise<Response> => {
    const route = routeOf(request);
    const early = refusedRequest(request, route);
    if (early !== null || route === null) return early ?? notFound();
    const nowMs = (options.now ?? Date.now)();
    const snapshot = await liveSnapshot(options, route, nowMs);
    if (snapshot === null) return notFound();
    let visitor: Visitor = guestVisitor(request);
    if (snapshot.access === 'email') {
      const verdict = await emailRefusal(snapshot, options.verifier, request);
      if ('refused' in verdict) return verdict.refused;
      visitor = { kind: 'verified', email: verdict.email };
    } else if (snapshot.marks.setting !== 'hidden') {
      visitor = await publicVisitor(request, options.verifier);
    }
    const marked = await markRequestResponse({
      options,
      request,
      snapshot,
      route,
      visitor,
      nowMs,
    });
    if (marked !== null) return marked;
    if (route.marks && route.markId === undefined) {
      return marksOfSnapshot(
        snapshot,
        options.inboxDirectory ?? null,
        request.method === 'HEAD',
        visitor,
      );
    }
    return pageResponse(request, snapshot, route, visitor);
  };
