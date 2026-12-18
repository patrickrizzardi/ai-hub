import type { Socket } from 'node:net';
import { RESPONSE_HEAD_MAX_BYTES, RESPONSE_READ_MAX_BYTES } from './limits';

export interface RawRequest {
  method: string;
  path: string;
  host: string;
  headers: ReadonlyArray<readonly [string, string]>;
  body: Uint8Array | null;
}

export interface RawResponse {
  status: number;
  statusText: string;
  headers: Array<[string, string]>;
  body: Buffer;
  bodyBytes: number;
  bodyCut: boolean;
}

const NO_BODY_STATUSES = new Set([204, 304]);
const HEAD_END = Buffer.from('\r\n\r\n');
const LINE_END = Buffer.from('\r\n');

const requestBytes = (request: RawRequest): Buffer => {
  const lines = [
    `${request.method} ${request.path} HTTP/1.1`,
    `Host: ${request.host}`,
    'Connection: close',
    ...request.headers.map(([name, value]) => `${name}: ${value}`),
    ...(request.body === null ? [] : [`Content-Length: ${request.body.length}`]),
    '',
    '',
  ];
  return Buffer.concat([
    Buffer.from(lines.join('\r\n'), 'latin1'),
    request.body === null ? Buffer.alloc(0) : Buffer.from(request.body),
  ]);
};

interface Head {
  status: number;
  statusText: string;
  headers: Array<[string, string]>;
}

const parseHead = (text: string): Head | string => {
  const [statusLine = '', ...headerLines] = text.split('\r\n');
  const match = /^HTTP\/1\.[01] (\d{3})(?: (.*))?$/.exec(statusLine);
  if (match === null) return 'The app answered with something that is not an HTTP/1.x response';
  const headers: Array<[string, string]> = [];
  for (const line of headerLines) {
    const colon = line.indexOf(':');
    if (colon <= 0) return 'The app sent a malformed header line';
    headers.push([line.slice(0, colon).trim(), line.slice(colon + 1).trim()]);
  }
  return { status: Number(match[1]), statusText: match[2] ?? '', headers };
};

const headerOf = (headers: ReadonlyArray<readonly [string, string]>, name: string): string | null =>
  headers.find(([candidate]) => candidate.toLowerCase() === name)?.[1] ?? null;

type BodyMode =
  | { kind: 'none' }
  | { kind: 'length'; remaining: number }
  | { kind: 'chunked' }
  | { kind: 'close' };

const bodyModeOf = (method: string, head: Head): BodyMode | string => {
  if (method === 'HEAD' || NO_BODY_STATUSES.has(head.status) || head.status < 200) {
    return { kind: 'none' };
  }
  if (headerOf(head.headers, 'transfer-encoding')?.toLowerCase().includes('chunked') === true) {
    return { kind: 'chunked' };
  }
  const length = headerOf(head.headers, 'content-length');
  if (length === null) return { kind: 'close' };
  if (!/^\d{1,15}$/.test(length)) return 'The app sent an invalid Content-Length';
  return { kind: 'length', remaining: Number(length) };
};

export const exchangeOverSocket = async (
  socket: Socket,
  request: RawRequest,
  timeoutMs: number,
): Promise<RawResponse> =>
  new Promise((resolve, reject) => {
    let pending = Buffer.alloc(0);
    let head: Head | null = null;
    let mode: BodyMode = { kind: 'none' };
    let chunkRemaining = -1;
    let chunkEndPending = false;
    const kept: Array<Buffer> = [];
    let bodyBytes = 0;
    let bodyCut = false;
    let settled = false;

    const finish = (outcome: RawResponse | Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (outcome instanceof Error) reject(outcome);
      else resolve(outcome);
    };
    const complete = (): void => {
      if (head === null) return;
      finish({
        status: head.status,
        statusText: head.statusText,
        headers: head.headers,
        body: Buffer.concat(kept),
        bodyBytes,
        bodyCut,
      });
    };
    const timer = setTimeout(() => {
      finish(new Error(`The app did not finish answering within ${timeoutMs / 1000} seconds`));
    }, timeoutMs);

    const take = (bytes: Buffer): void => {
      const room = RESPONSE_READ_MAX_BYTES - bodyBytes;
      if (bytes.length > room) {
        kept.push(bytes.subarray(0, Math.max(room, 0)));
        bodyBytes = RESPONSE_READ_MAX_BYTES;
        bodyCut = true;
        return;
      }
      kept.push(bytes);
      bodyBytes += bytes.length;
    };

    const readChunked = (): void => {
      for (;;) {
        if (chunkEndPending) {
          if (pending.length < 2) return;
          pending = pending.subarray(2);
          chunkEndPending = false;
          continue;
        }
        if (chunkRemaining < 0) {
          const end = pending.indexOf(LINE_END);
          if (end < 0) return;
          const size = pending.subarray(0, end).toString('latin1').split(';')[0]?.trim() ?? '';
          pending = pending.subarray(end + 2);
          if (!/^[0-9a-fA-F]{1,8}$/.test(size)) {
            finish(new Error('The app sent an invalid chunk size'));
            return;
          }
          chunkRemaining = Number.parseInt(size, 16);
          if (chunkRemaining === 0) {
            complete();
            return;
          }
          continue;
        }
        if (pending.length === 0) return;
        const piece = pending.subarray(0, Math.min(pending.length, chunkRemaining));
        take(piece);
        pending = pending.subarray(piece.length);
        chunkRemaining -= piece.length;
        if (bodyCut) {
          complete();
          return;
        }
        if (chunkRemaining === 0) {
          chunkRemaining = -1;
          chunkEndPending = true;
        }
      }
    };

    const onData = (chunk: Buffer): void => {
      pending = Buffer.concat([pending, chunk]);
      for (;;) {
        if (head === null) {
          const end = pending.indexOf(HEAD_END);
          if (end < 0) {
            if (pending.length > RESPONSE_HEAD_MAX_BYTES) {
              finish(new Error('The app sent a response head over 16 KB'));
            }
            return;
          }
          const parsed = parseHead(pending.subarray(0, end).toString('latin1'));
          pending = pending.subarray(end + 4);
          if (typeof parsed === 'string') {
            finish(new Error(parsed));
            return;
          }
          if (parsed.status < 200 && parsed.status !== 101) continue;
          const bodyMode = bodyModeOf(request.method, parsed);
          if (typeof bodyMode === 'string') {
            finish(new Error(bodyMode));
            return;
          }
          head = parsed;
          mode = bodyMode;
        }
        if (mode.kind === 'none') {
          complete();
          return;
        }
        if (mode.kind === 'length') {
          const piece = pending.subarray(0, Math.min(pending.length, mode.remaining));
          take(piece);
          pending = pending.subarray(piece.length);
          mode.remaining -= piece.length;
          if (mode.remaining === 0 || bodyCut) complete();
          return;
        }
        if (mode.kind === 'chunked') {
          readChunked();
          return;
        }
        take(pending);
        pending = Buffer.alloc(0);
        if (bodyCut) complete();
        return;
      }
    };

    socket.on('data', onData);
    socket.once('error', (error) => {
      finish(new Error(`The connection to the app failed: ${error.message}`));
    });
    socket.once('close', () => {
      if (head !== null && mode.kind === 'close') {
        complete();
        return;
      }
      finish(new Error('The app closed the connection before it finished answering'));
    });
    socket.resume();
    socket.write(requestBytes(request));
  });
