import type { SessionFile } from '@shared/validation/SessionFile';
import { FILE_MIMES, kindOfFileName } from '@shared/validation/SessionFile';
import type { SessionImage } from '@shared/validation/SessionImage';
import { IMAGE_MIMES } from '@shared/validation/SessionImage';
import type { SessionQuestionView } from '@shared/validation/SessionQuestion';

/*
 * The image, file and question routes of the Sessions flow tests' in-memory hub (testServer.tsx), split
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

/** A session file as the hub stores it, made with sensible defaults. */
export const sessionFile = (id: string, over: Partial<SessionFile> = {}): SessionFile => ({
  id,
  sessionId: rootId,
  name: 'Q3-vendor-contract-signed-final.pdf',
  kind: 'pdf',
  mime: FILE_MIMES.pdf,
  codec: null,
  bytes: 2_516_582,
  pages: 18,
  source: 'user',
  path: null,
  messageId: null,
  forwardedFromFileId: null,
  forwardedBySessionId: null,
  forwardedByAgentName: null,
  createdAt: stamp,
  ...over,
});

/** What an upload answers with when its last chunk arrives: an image for an image type, else a file. */
const completedUpload = (
  uploadId: string,
  upload: { readonly name: string; readonly mime: string; readonly bytes: number },
): { readonly image: SessionImage } | { readonly file: SessionFile } => {
  const kind = kindOfFileName(upload.name);
  if (kind === null || (IMAGE_MIMES as ReadonlyArray<string>).includes(upload.mime)) {
    return {
      image: sessionImage(`77777777-7777-4777-8777-${uploadId.slice(-12)}`, {
        source: 'user',
        name: upload.name,
        path: null,
        bytes: upload.bytes,
      }),
    };
  }
  return {
    file: sessionFile(`88888888-8888-4888-8888-${uploadId.slice(-12)}`, {
      name: upload.name,
      kind,
      mime: FILE_MIMES[kind],
      bytes: upload.bytes,
      pages: kind === 'pdf' ? 18 : null,
    }),
  };
};

interface HeldUpload {
  name: string;
  mime: string;
  bytes: number;
  received: number;
}

/** POST /sessions/:id/uploads: an upload that holds nothing yet. */
const startUpload = (uploads: Map<string, HeldUpload>, requestBody: string): Response => {
  const id = `66666666-6666-4666-8666-${String(uploads.size + 1).padStart(12, '0')}`;
  const body = JSON.parse(requestBody) as { name: string; mime: string; bytes: number };
  uploads.set(id, { name: body.name, mime: body.mime, bytes: body.bytes, received: 0 });
  return new Response(JSON.stringify({ upload: { id, received: 0, bytes: body.bytes } }), {
    status: 201,
  });
};

/** GET /sessions/:id/images and /files: the session's list, oldest first; undefined for any other path. */
const listAnswer = (
  path: string,
  images: Record<string, Array<SessionImage>>,
  files: Record<string, Array<SessionFile>>,
): Response | undefined => {
  const list = /^\/sessions\/([^/]+)\/(images|files)$/.exec(path);
  if (list?.[1] === undefined) {
    return undefined;
  }
  const body =
    list[2] === 'images' ? { images: images[list[1]] ?? [] } : { files: files[list[1]] ?? [] };
  return new Response(JSON.stringify(body), { status: 200 });
};

/**
 * The image and file routes (shared/validation/SessionImage.ts and SessionFile.ts) in memory: an
 * upload takes its chunks at their offsets and becomes an image (an announced image type) or a file
 * (any other) when the last arrives, and a session's images and files are listed from `held` and
 * `heldFiles`. Answers undefined for any other path.
 */
export const imageRoutes = (
  held: Record<string, Array<SessionImage>>,
  heldFiles: Record<string, Array<SessionFile>> = {},
): ((path: string, url: URL, init: RequestInit | undefined) => Response | undefined) => {
  const uploads = new Map<string, HeldUpload>();
  const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), { status });
  return (path, url, init) => {
    const method = init?.method ?? 'GET';
    const listed = listAnswer(path, held, heldFiles);
    if (listed !== undefined) {
      return listed;
    }
    if (method === 'POST' && /^\/sessions\/[^/]+\/uploads$/.test(path)) {
      return startUpload(uploads, init?.body as string);
    }
    const chunk = /^\/media\/uploads\/([^/]+)\/chunk$/.exec(path);
    const upload = uploads.get(chunk?.[1] ?? '');
    if (method === 'PUT' && chunk?.[1] !== undefined && upload !== undefined) {
      const { size } = init?.body as Blob;
      upload.received = Number(url.searchParams.get('offset')) + size;
      if (upload.received < upload.bytes) {
        return json({ upload: { id: chunk[1], received: upload.received, bytes: upload.bytes } });
      }
      return json(completedUpload(chunk[1], upload));
    }
    if (method === 'DELETE' && /^\/(uploads|images|files)\//.test(path)) {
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
