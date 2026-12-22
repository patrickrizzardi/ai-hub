import { parseSubmittedMark, readSubmissions, storeSubmission } from './inbox';
import type { Submission } from './inbox';
import { readMarkEvents } from './markEvents';
import type { MarkEvent } from './markEvents';
import { foldMarks } from './markFold';
import type { ShareSnapshot } from './snapshot';

export const MARK_BODY_MAX_BYTES = 48 * 1024;
export const WRITES_PER_WINDOW_MAX = 10;
const WRITE_WINDOW_MS = 60_000;

const jsonHeaders = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
};

export const jsonResponse = (status: number, body: unknown, head = false): Response =>
  new Response(head ? null : JSON.stringify(body), { status, headers: jsonHeaders });

export const refused = (status: number, message: string): Response =>
  jsonResponse(status, { error: message });

export const marksOfSnapshot = async (
  snapshot: ShareSnapshot,
  inboxDirectory: string | null,
  head: boolean,
  viewerEmail: string | null = null,
): Promise<Response> => {
  if (snapshot.marks.setting === 'hidden') return refused(404, 'This share shows no marks');
  const numberOfFrame = new Map(
    snapshot.frames.map((frame, position) => [frame.frameId, position + 1] as const),
  );
  const ownerMarks = snapshot.marks.items.flatMap((mark) => {
    const frame = numberOfFrame.get(mark.frameId);
    return frame === undefined
      ? []
      : [
          {
            source: 'owner' as const,
            email: null,
            number: mark.number,
            frame,
            shape: mark.shape,
            comment: mark.comment,
            elementSelector: mark.elementSelector ?? null,
            elementSnippet: mark.elementSnippet ?? null,
          },
        ];
  });
  let submissions: Array<Submission> = [];
  let events: Array<MarkEvent> = [];
  if (snapshot.access === 'email' && inboxDirectory !== null) {
    try {
      submissions = await readSubmissions(inboxDirectory, snapshot.linkId);
      events = await readMarkEvents(inboxDirectory, snapshot.linkId);
    } catch (error) {
      console.error(`Reading the marks of share ${snapshot.linkId} failed`, error);
      return refused(503, 'The marks could not be read');
    }
  }
  const shown = submissions.filter(
    (submission) =>
      numberOfFrame.has(submission.frameId) &&
      submission.version === snapshot.artifactVersion &&
      snapshot.emails.includes(submission.email),
  );
  const viewerMarks = foldMarks(shown, events, snapshot.marks.outside ?? []).flatMap(
    ({ submission, comment, shape, editedAt, editedByOwner }) => {
      const frame = numberOfFrame.get(submission.frameId);
      return frame === undefined
        ? []
        : [
            {
              source: 'external' as const,
              email: submission.email,
              id: submission.email === viewerEmail ? submission.id : null,
              number: snapshot.marks.outsideNumbers?.[submission.id] ?? null,
              frame,
              shape,
              comment,
              elementSelector: submission.elementSelector,
              elementSnippet: submission.elementSnippet,
              editedAt,
              editedByOwner,
            },
          ];
    },
  );
  return jsonResponse(
    200,
    { setting: snapshot.marks.setting, marks: [...ownerMarks, ...viewerMarks] },
    head,
  );
};

const writeTimes = new Map<string, Array<number>>();

export const underRateLimit = (key: string, nowMs: number): boolean => {
  const recent = (writeTimes.get(key) ?? []).filter((at) => nowMs - at < WRITE_WINDOW_MS);
  if (recent.length >= WRITES_PER_WINDOW_MAX) {
    writeTimes.set(key, recent);
    return false;
  }
  writeTimes.set(key, [...recent, nowMs]);
  return true;
};

export const forgetWriteTimes = (): void => {
  writeTimes.clear();
};

export const readBodyText = async (request: Request): Promise<string | 'too-large'> => {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (declared > MARK_BODY_MAX_BYTES) return 'too-large';
  if (request.body === null) return '';
  const reader = request.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
  const chunks: Array<Uint8Array> = [];
  let total = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    const { value } = chunk;
    total += value.byteLength;
    if (total > MARK_BODY_MAX_BYTES) {
      await reader.cancel();
      return 'too-large';
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
};

export const fromThisHost = (request: Request): boolean => {
  const origin = request.headers.get('origin');
  if (origin === null) return true;
  try {
    return new URL(origin).host === request.headers.get('host');
  } catch {
    return false;
  }
};

export interface MarkWrite {
  request: Request;
  snapshot: ShareSnapshot;
  verifiedEmail: string;
  inboxDirectory: string | null;
  nowMs: number;
}

export const writeMark = async (write: MarkWrite): Promise<Response> => {
  const { request, snapshot, verifiedEmail, inboxDirectory, nowMs } = write;
  if (snapshot.marks.setting !== 'write') return refused(404, 'This share takes no marks');
  if (inboxDirectory === null) return refused(503, 'Marks are not set up');
  if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) {
    return refused(415, 'Send the mark as application/json');
  }
  if (!fromThisHost(request)) return refused(403, 'Marks can only be sent from the share page');
  const text = await readBodyText(request);
  if (text === 'too-large') return refused(413, 'The mark is too large');
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    return refused(400, 'The body is not JSON');
  }
  const parsed = parseSubmittedMark(body);
  if (!parsed.ok) return refused(400, parsed.reason);
  const frame = snapshot.frames[parsed.value.frame - 1];
  if (frame === undefined) return refused(404, 'No such frame');
  if (frame.frameId === null) {
    return refused(409, 'This share must be republished before it takes marks');
  }
  if (!underRateLimit(`${snapshot.linkId}|${verifiedEmail}`, nowMs)) {
    return refused(429, 'Too many marks in a minute; wait and try again');
  }
  const stored = await storeSubmission(inboxDirectory, {
    format: 1,
    linkId: snapshot.linkId,
    email: verifiedEmail,
    frameId: frame.frameId,
    version: snapshot.artifactVersion,
    shape: parsed.value.shape,
    comment: parsed.value.comment,
    elementSelector: parsed.value.elementSelector,
    elementSnippet: parsed.value.elementSnippet,
    createdAt: new Date(nowMs).toISOString(),
  });
  if (!stored.ok) {
    return refused(
      429,
      stored.full === 'email'
        ? 'You have sent as many marks as this share takes'
        : 'This share has reached the most marks it takes',
    );
  }
  return jsonResponse(201, { id: stored.id });
};
