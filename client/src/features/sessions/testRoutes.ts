import type { SessionImage } from '@shared/validation/SessionImage';
import type { SessionQuestionView } from '@shared/validation/SessionQuestion';

/*
 * The image and question routes of the Sessions flow tests' in-memory hub (testServer.tsx), split
 * out of it to keep that file under the line cap. The fixed ids and timestamp they share with it
 * live here so neither file imports the other.
 */

export const rootId = '11111111-1111-4111-8111-111111111111';
export const stamp = '2026-10-30T12:00:00.000Z';

/** A session image as the hub stores it, made with sensible defaults. */
export const sessionImage = (id: string, over: Partial<SessionImage> = {}): SessionImage => ({
  id,
  sessionId: rootId,
  source: 'agent',
  name: 'board-before-1440.png',
  mime: 'image/png',
  bytes: 231_000,
  width: 1440,
  height: 900,
  path: '.claude/shots/board-before-1440.png',
  messageId: null,
  forwardedFromImageId: null,
  forwardedBySessionId: null,
  forwardedByAgentName: null,
  createdAt: stamp,
  ...over,
});

/**
 * The image routes (shared/validation/SessionImage.ts) in memory: an upload takes its chunks at
 * their offsets and becomes an image when the last arrives, and a session's images are listed from
 * `held`. Answers undefined for any other path.
 */
export const imageRoutes = (
  held: Record<string, Array<SessionImage>>,
): ((path: string, url: URL, init: RequestInit | undefined) => Response | undefined) => {
  const uploads = new Map<string, { name: string; bytes: number; received: number }>();
  const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), { status });
  return (path, url, init) => {
    const method = init?.method ?? 'GET';
    const list = /^\/sessions\/([^/]+)\/images$/.exec(path);
    if (list?.[1] !== undefined) {
      return json({ images: held[list[1]] ?? [] });
    }
    if (method === 'POST' && /^\/sessions\/[^/]+\/uploads$/.test(path)) {
      const id = `66666666-6666-4666-8666-${String(uploads.size + 1).padStart(12, '0')}`;
      const body = JSON.parse(init?.body as string) as { name: string; bytes: number };
      uploads.set(id, { name: body.name, bytes: body.bytes, received: 0 });
      return json({ upload: { id, received: 0, bytes: body.bytes } }, 201);
    }
    const chunk = /^\/media\/uploads\/([^/]+)\/chunk$/.exec(path);
    const upload = uploads.get(chunk?.[1] ?? '');
    if (method === 'PUT' && chunk?.[1] !== undefined && upload !== undefined) {
      const { size } = init?.body as Blob;
      upload.received = Number(url.searchParams.get('offset')) + size;
      if (upload.received < upload.bytes) {
        return json({ upload: { id: chunk[1], received: upload.received, bytes: upload.bytes } });
      }
      return json({
        image: sessionImage(`77777777-7777-4777-8777-${chunk[1].slice(-12)}`, {
          source: 'user',
          name: upload.name,
          path: null,
          bytes: upload.bytes,
        }),
      });
    }
    if (method === 'DELETE' && /^\/(uploads|images)\//.test(path)) {
      return new Response(null, { status: 204 });
    }
    return undefined;
  };
};

/**
 * The question routes (shared/validation/SessionQuestion.ts) over `held`: a session's list, and an
 * answer that takes an open question and answers it answered, or refuses one no longer open with
 * 409 and the question as it stands. Answers undefined for any other path.
 */
export const questionRoute = (
  held: Record<string, Array<SessionQuestionView>>,
  path: string,
  method: string,
  body: unknown,
): Response | undefined => {
  const json = (answer: unknown, status = 200): Response =>
    new Response(JSON.stringify(answer), { status });
  const list = /^\/sessions\/([^/]+)\/questions$/.exec(path);
  if (method === 'GET' && list?.[1] !== undefined) {
    return json({ questions: held[list[1]] ?? [] });
  }
  const answer = /^\/questions\/([^/]+)\/answer$/.exec(path);
  if (method !== 'POST' || answer?.[1] === undefined) {
    return undefined;
  }
  for (const questions of Object.values(held)) {
    const at = questions.findIndex((question) => question.id === answer[1]);
    const question = questions[at];
    if (question === undefined) {
      continue;
    }
    if (question.state !== 'open') {
      return json({ error: 'This question was already answered.', current: question }, 409);
    }
    const given = JSON.parse(typeof body === 'string' ? body : '{}') as {
      picked: Array<number>;
      text: string | null;
    };
    const answered: SessionQuestionView = {
      ...question,
      state: 'answered',
      answer: { picked: given.picked, text: given.text },
      closedAt: '2026-10-30T14:02:00.000Z',
    };
    questions[at] = answered;
    return json(answered);
  }
  return json({ error: 'No such question' }, 404);
};
