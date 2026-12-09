import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { isMediaId, mediaPath } from './paths';
import { proofMediaOf } from './read';

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; sandbox",
  'cross-origin-resource-policy': 'same-origin',
} as const;

type ByteRange = { start: number; end: number } | 'unsatisfiable' | null;

export const parseByteRange = (header: string | undefined, size: number): ByteRange => {
  if (header === undefined) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (match === null) return 'unsatisfiable';
  const [, startText = '', endText = ''] = match;
  if (startText === '' && endText === '') return 'unsatisfiable';
  if (startText === '') {
    const suffix = Number(endText);
    if (suffix === 0) return 'unsatisfiable';
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(startText);
  const end = endText === '' ? size - 1 : Math.min(Number(endText), size - 1);
  if (start >= size || start > end) return 'unsatisfiable';
  return { start, end };
};

const answerJson = (response: ServerResponse, status: number, message: string): void => {
  const text = JSON.stringify({ error: message });
  response.writeHead(status, {
    ...SECURITY_HEADERS,
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  response.end(text);
};

export const serveProofMedia = async (
  request: IncomingMessage,
  response: ServerResponse,
  userId: number,
  mediaId: string,
): Promise<void> => {
  const media = isMediaId(mediaId) ? await proofMediaOf(userId, mediaId.toLowerCase()) : null;
  const info = media === null ? null : await stat(mediaPath(mediaId)).catch(() => null);
  if (media === null || info === null) {
    answerJson(response, 404, 'No such recording');
    return;
  }
  const range = parseByteRange(request.headers.range, media.bytes);
  if (range === 'unsatisfiable') {
    response.writeHead(416, { ...SECURITY_HEADERS, 'content-range': `bytes */${media.bytes}` });
    response.end();
    return;
  }
  const headers = {
    ...SECURITY_HEADERS,
    'content-type': media.mime,
    'accept-ranges': 'bytes',
    'cache-control': 'private, max-age=31536000, immutable',
  };
  if (range === null) {
    response.writeHead(200, { ...headers, 'content-length': media.bytes });
  } else {
    response.writeHead(206, {
      ...headers,
      'content-length': range.end - range.start + 1,
      'content-range': `bytes ${range.start}-${range.end}/${media.bytes}`,
    });
  }
  const stream = createReadStream(
    mediaPath(mediaId),
    range === null ? {} : { start: range.start, end: range.end },
  );
  await pipeline(stream, response).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw error;
  });
};
