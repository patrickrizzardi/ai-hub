import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { UPLOAD_CHUNK_BYTES } from '../../../shared/validation/SessionImage';
import { parseByteRange, serveProofMedia } from '../artifacts/proof/serve';
import { readFileBytes, readFileInfo } from '../files/store';
import type { FileDownload } from '../files/store';
import { signedInBy } from '../../transport/hooks/auth';
import { isAllowedOrigin, readAllowedOrigins } from '../../transport/ws/options';
import { BASE_STATUS } from '../../transport/errors';
import { ImageError } from './errors';
import { putChunk, readImage } from './store';

/*
 * The media listener: the two routes of a session's images that carry raw bytes, on a listener of
 * its own in the hub's process (MEDIA_PORT, 3201), because YinzerFlow cannot carry them: a request
 * body arrives as a string decoded with loss, and a Buffer answer goes out re-encoded (measured in the
 * chat-images spike, as for the editor: .claude/spikes/editor-seam-findings.md, section 3). It is
 * not published: the client's dev server forwards /api/v1/media to it over the compose network
 * (client/vite.config.ts), so the browser sees one origin and the hub_session cookie, an <img src>
 * and the browser's cache all work as for any route of the app.
 *
 *   PUT /api/v1/media/uploads/:uploadId/chunk?offset=N   the chunk's bytes as the body, at most
 *       UPLOAD_CHUNK_BYTES -> { upload } while bytes are missing, { image } or { file } for the chunk
 *       that completes it; 409 { upload } when `offset` is not where the upload is (store.ts putChunk)
 *   GET /api/v1/media/images/:imageId                     the image's bytes
 *   GET /api/v1/media/files/:fileId                       the file's original bytes (see below)
 *   GET /api/v1/media/proof/:mediaId                      a proof recording's bytes, streamed from disk
 *       with Range support (modules/artifacts/proof/serve.ts); the owner's only, else 404
 *
 * Every request, before anything else: the hub_session cookie must hold a live sign-in, checked by
 * the same function requireUser uses (transport/hooks/auth.ts signedInBy), else 401; nothing is
 * renewed here, the app's own requests do that. A PUT that sends an Origin must send one of the
 * hub client's (WS_ALLOWED_ORIGINS), else 403, as every write to the app (transport/hooks/origin.ts).
 * An upload or image that is not the caller's is 404, the same as one that does not exist.
 *
 * A file goes out as shared/validation/SessionFile.ts says: a PDF inline as application/pdf, a video
 * inline under the type its bytes show, a text file inline as text/plain whatever its extension (so
 * .html and .svg show as source and never run), an Office file or an archive as an attachment under
 * its own type; always with the file's name in Content-Disposition, nosniff, a sandbox
 * Content-Security-Policy (not on a PDF, which Chrome's viewer refuses to show under it) and the
 * images' cache header. A PDF and a video honor Range, a video streamed in FILE_SLICE_BYTES slices.
 *
 * A PUT's body is read only up to UPLOAD_CHUNK_BYTES: a Content-Length over it, or a body that runs
 * past it, is 413 and the connection is closed. An image goes out with the type found in its bytes
 * when it was stored (decode.ts), never one a request named, with nosniff, a Content-Security-Policy
 * of default-src 'none' (an image opened as a page runs nothing) and a private cache header of one
 * year, immutable: an image never changes once stored.
 *
 * Limits: the framework's rate limiter is not in this path. One message's images are up to 8 x 10 MB
 * in 512 KB chunks, 160 PUTs, and a session's transcript loads every image it holds, so each user
 * gets PUTS_PER_MINUTE and GETS_PER_MINUTE here, counted in this process, past which a request is
 * 429: enough for two full messages a minute and every resume, and for a page of images without
 * the cache.
 */

const PREFIX = '/api/v1/media/';
const CHUNK_ROUTE = /^uploads\/([^/]+)\/chunk$/;
const IMAGE_ROUTE = /^images\/([^/]+)$/;
const FILE_ROUTE = /^files\/([^/]+)$/;
const PROOF_ROUTE = /^proof\/([^/]+)$/;

export const PUTS_PER_MINUTE = 400;
export const GETS_PER_MINUTE = 1200;
const WINDOW_MS = 60_000;

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'",
  'cross-origin-resource-policy': 'same-origin',
} as const;

const answer = (response: ServerResponse, status: number, body: unknown): void => {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    ...SECURITY_HEADERS,
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  response.end(text);
};

const IMAGE_STATUS: Record<ImageError['kind'], number> = { ...BASE_STATUS };

// Each user's requests in the current minute, per kind; a fixed window, forgotten as it ends.
const createLimiter = (perMinute: number): ((userId: number) => boolean) => {
  let windowStart = Date.now();
  let counts = new Map<number, number>();
  return (userId) => {
    const now = Date.now();
    if (now - windowStart >= WINDOW_MS) {
      windowStart = now;
      counts = new Map();
    }
    const count = (counts.get(userId) ?? 0) + 1;
    counts.set(userId, count);
    return count <= perMinute;
  };
};

type BodyRead = { kind: 'body'; data: Buffer } | { kind: 'tooLarge' } | { kind: 'aborted' };

// The request's body, refused once it passes `cap` bytes.
const readBody = async (request: IncomingMessage, cap: number): Promise<BodyRead> =>
  new Promise((resolve) => {
    const parts: Array<Buffer> = [];
    let size = 0;
    let settled = false;
    const settle = (read: BodyRead): void => {
      if (settled) return;
      settled = true;
      resolve(read);
    };
    request.on('data', (part: Buffer) => {
      size += part.length;
      if (size > cap) {
        settle({ kind: 'tooLarge' });
        request.pause();
        return;
      }
      parts.push(part);
    });
    request.on('end', () => {
      settle({ kind: 'body', data: Buffer.concat(parts) });
    });
    request.on('error', () => {
      settle({ kind: 'aborted' });
    });
    request.on('close', () => {
      settle({ kind: 'aborted' });
    });
  });

const headerRecord = (request: IncomingMessage): Record<string, string | undefined> => {
  const headers: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    headers[name] = Array.isArray(value) ? value.join(', ') : value;
  }
  return headers;
};

const tooLarge = (response: ServerResponse): void => {
  response.setHeader('connection', 'close');
  answer(response, 413, { error: 'A chunk is at most 512 KB.' });
};

interface Deps {
  clientOrigins: ReadonlyArray<string>;
  // each user's requests a minute, PUTS_PER_MINUTE and GETS_PER_MINUTE unless given
  perMinute?: { puts: number; gets: number };
}

const putChunkRoute = async (
  { request, response }: { request: IncomingMessage; response: ServerResponse },
  userId: number,
  uploadId: string,
  query: URLSearchParams,
): Promise<void> => {
  const offsetText = query.get('offset') ?? '';
  if (!/^\d{1,9}$/.test(offsetText)) {
    answer(response, 400, { error: 'A chunk needs its offset, a whole number of bytes.' });
    return;
  }
  const declared = Number(request.headers['content-length'] ?? '0');
  if (declared > UPLOAD_CHUNK_BYTES) {
    tooLarge(response);
    request.destroy();
    return;
  }
  const read = await readBody(request, UPLOAD_CHUNK_BYTES);
  if (read.kind === 'aborted') return;
  if (read.kind === 'tooLarge') {
    tooLarge(response);
    request.destroy();
    return;
  }
  const outcome = await putChunk(userId, uploadId, Number(offsetText), read.data);
  if (outcome.kind === 'image') answer(response, 200, { image: outcome.image });
  else if (outcome.kind === 'file') answer(response, 200, { file: outcome.file });
  else answer(response, outcome.kind === 'behind' ? 409 : 200, { upload: outcome.upload });
};

const getImageRoute = async (
  response: ServerResponse,
  userId: number,
  imageId: string,
): Promise<void> => {
  const image = await readImage(userId, imageId);
  if (image === null) {
    answer(response, 404, { error: 'No such image' });
    return;
  }
  response.writeHead(200, {
    ...SECURITY_HEADERS,
    'content-type': image.mime,
    'content-length': image.data.length,
    'cache-control': 'private, max-age=31536000, immutable',
  });
  response.end(image.data);
};

// How a file is served: the type and whether a browser may show it. A text file is always
// text/plain, never the type its name suggests, so markup in it is shown, not run.
const FILE_SECURITY_HEADERS = {
  ...SECURITY_HEADERS,
  'content-security-policy': 'sandbox',
} as const;

// A PDF carries no Content-Security-Policy: Chrome's PDF viewer shows nothing for a PDF served
// with `sandbox`. Its viewer runs the document outside the hub's origin, so it gets no access to the
// hub's cookies or API.
const PDF_SECURITY_HEADERS = {
  'x-content-type-options': SECURITY_HEADERS['x-content-type-options'],
  'cross-origin-resource-policy': SECURITY_HEADERS['cross-origin-resource-policy'],
} as const;

const contentDispositionOf = (disposition: 'inline' | 'attachment', name: string): string =>
  `${disposition}; filename*=UTF-8''${encodeURIComponent(name).replaceAll(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)}`;

const RANGED_KINDS: ReadonlySet<FileDownload['kind']> = new Set(['pdf', 'video']);
const INLINE_KINDS: ReadonlySet<FileDownload['kind']> = new Set(['pdf', 'text', 'video']);

export const FILE_SLICE_BYTES = 2 * 1024 * 1024;

const fileHeaders = (file: FileDownload): Record<string, string> => ({
  ...(file.kind === 'pdf' ? PDF_SECURITY_HEADERS : FILE_SECURITY_HEADERS),
  'content-type': file.kind === 'text' ? 'text/plain; charset=utf-8' : file.mime,
  'content-disposition': contentDispositionOf(
    INLINE_KINDS.has(file.kind) ? 'inline' : 'attachment',
    file.name,
  ),
  'cache-control': 'private, max-age=31536000, immutable',
  ...(RANGED_KINDS.has(file.kind) ? { 'accept-ranges': 'bytes' } : {}),
});

const untilDrainedOrClosed = async (response: ServerResponse): Promise<'drained' | 'closed'> =>
  new Promise((resolve) => {
    if (response.destroyed) {
      resolve('closed');
      return;
    }
    const settle = (outcome: 'drained' | 'closed'): void => {
      response.off('drain', onDrain);
      response.off('close', onClose);
      resolve(outcome);
    };
    const onDrain = (): void => settle('drained');
    const onClose = (): void => settle('closed');
    response.once('drain', onDrain);
    response.once('close', onClose);
  });

export const streamFileBytes = async (
  response: ServerResponse,
  fileId: string,
  range: { offset: number; length: number },
): Promise<void> => {
  const end = range.offset + range.length;
  for (let at = range.offset; at < end && !response.destroyed; at += FILE_SLICE_BYTES) {
    const chunk = await readFileBytes(fileId, at, Math.min(FILE_SLICE_BYTES, end - at));
    if (chunk.length === 0) {
      response.destroy();
      return;
    }
    if (!response.write(chunk) && (await untilDrainedOrClosed(response)) === 'closed') return;
  }
  response.end();
};

const getFileRoute = async (
  request: IncomingMessage,
  response: ServerResponse,
  userId: number,
  fileId: string,
): Promise<void> => {
  const file = await readFileInfo(userId, fileId);
  if (file === null) {
    answer(response, 404, { error: 'No such file' });
    return;
  }
  const headers = fileHeaders(file);
  const range = RANGED_KINDS.has(file.kind)
    ? parseByteRange(request.headers.range, file.bytes)
    : null;
  if (range === 'unsatisfiable') {
    response.writeHead(416, { ...headers, 'content-range': `bytes */${file.bytes}` });
    response.end();
    return;
  }
  const { start, end } = range ?? { start: 0, end: file.bytes - 1 };
  response.writeHead(range === null ? 200 : 206, {
    ...headers,
    'content-length': end - start + 1,
    ...(range === null ? {} : { 'content-range': `bytes ${start}-${end}/${file.bytes}` }),
  });
  await streamFileBytes(response, fileId, { offset: start, length: end - start + 1 });
};

interface Route {
  kind: 'chunk' | 'image' | 'file' | 'proof';
  id: string;
}

// Which route a request is: a chunk PUT, or an image or file GET; null for anything else.
const routeOf = (method: string | undefined, pathname: string): Route | null => {
  if (!pathname.startsWith(PREFIX)) return null;
  const rest = pathname.slice(PREFIX.length);
  const candidates: ReadonlyArray<[Route['kind'], RegExp, string]> = [
    ['chunk', CHUNK_ROUTE, 'PUT'],
    ['image', IMAGE_ROUTE, 'GET'],
    ['file', FILE_ROUTE, 'GET'],
    ['proof', PROOF_ROUTE, 'GET'],
  ];
  for (const [kind, pattern, wanted] of candidates) {
    const found = pattern.exec(rest);
    if (found !== null && method === wanted) return { kind, id: found[1] ?? '' };
  }
  return null;
};

export const createMediaListener = ({
  clientOrigins,
  perMinute = { puts: PUTS_PER_MINUTE, gets: GETS_PER_MINUTE },
}: Deps): Server => {
  const puts = createLimiter(perMinute.puts);
  const gets = createLimiter(perMinute.gets);
  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? '/', 'http://media');
    const route = routeOf(request.method, url.pathname);
    if (route === null) {
      answer(response, 404, { error: 'Not found' });
      return;
    }
    const signedIn = await signedInBy(headerRecord(request));
    if (signedIn === null) {
      answer(response, 401, { error: 'Not signed in' });
      return;
    }
    const { userId } = signedIn.session;
    if (route.kind === 'chunk') {
      if (!isAllowedOrigin(request.headers.origin, clientOrigins)) {
        answer(response, 403, { error: 'Not allowed from this origin' });
        return;
      }
      if (!puts(userId)) {
        answer(response, 429, { error: 'Too many requests' });
        return;
      }
      await putChunkRoute({ request, response }, userId, route.id, url.searchParams);
      return;
    }
    if (!gets(userId)) {
      answer(response, 429, { error: 'Too many requests' });
      return;
    }
    if (route.kind === 'proof') await serveProofMedia(request, response, userId, route.id);
    else if (route.kind === 'file') await getFileRoute(request, response, userId, route.id);
    else await getImageRoute(response, userId, route.id);
  };
  return createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      if (error instanceof ImageError) {
        answer(response, IMAGE_STATUS[error.kind], { error: error.message });
        return;
      }
      console.error(`media ${request.method} ${request.url} failed`, error);
      if (response.headersSent) response.destroy();
      else answer(response, 500, { error: 'Something went wrong' });
    });
  });
};

export interface MediaListener {
  port: number;
  close: () => Promise<void>;
}

// Starts the listener inside the container, on MEDIA_PORT unless given (0 picks a free one).
export const startMediaListener = async (
  port = Number(Bun.env['MEDIA_PORT'] ?? 3201),
): Promise<MediaListener> => {
  const server = createMediaListener({ clientOrigins: readAllowedOrigins() });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '0.0.0.0', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  return {
    port: typeof address === 'object' && address !== null ? address.port : port,
    close: async () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      }),
  };
};
