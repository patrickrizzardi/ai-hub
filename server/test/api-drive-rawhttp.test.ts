import { afterEach, describe, expect, test } from 'bun:test';
import { createConnection, createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { exchangeOverSocket } from '../modules/apiDrive/rawHttp';
import type { RawRequest } from '../modules/apiDrive/rawHttp';
import { RESPONSE_READ_MAX_BYTES } from '../modules/apiDrive/limits';

type Step = string | Buffer | { wait: number } | 'end';

interface Peer {
  socket: Socket;
  received: () => string;
}

const openServers: Array<Server> = [];

const GET: RawRequest = {
  method: 'GET',
  path: '/thing',
  host: '127.0.0.1:4321',
  headers: [],
  body: null,
};

const talkTo = async (steps: ReadonlyArray<Step>): Promise<Peer> => {
  let received = '';
  let scriptStarted = false;
  const server = createServer((connection) => {
    connection.on('data', (chunk) => {
      received += chunk.toString('latin1');
      if (!received.includes('\r\n\r\n') || scriptStarted) return;
      scriptStarted = true;
      void (async () => {
        for (const step of steps) {
          if (step === 'end') connection.end();
          else if (typeof step === 'object' && 'wait' in step) await Bun.sleep(step.wait);
          else connection.write(step);
        }
      })();
    });
    connection.on('error', () => undefined);
  });
  openServers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  const socket = createConnection({ host: '127.0.0.1', port });
  await new Promise<void>((resolve) => {
    socket.once('connect', resolve);
  });
  return { socket, received: () => received };
};

afterEach(async () => {
  for (const server of openServers.splice(0)) {
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  }
});

const answered = async (
  steps: ReadonlyArray<Step>,
  request: RawRequest = GET,
  timeoutMs = 3000,
) => {
  const peer = await talkTo(steps);
  return exchangeOverSocket(peer.socket, request, timeoutMs);
};

describe('reading an answer over a socket', () => {
  test.each([
    {
      name: 'a Content-Length body, with the connection left open',
      steps: ['HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello'],
      request: GET,
      expected: { status: 200, statusText: 'OK', body: 'hello' },
    },
    {
      name: 'a Content-Length body split across writes',
      steps: [
        'HTTP/1.1 200 OK\r\nContent-Le',
        { wait: 10 },
        'ngth: 6\r\n\r\nabc',
        { wait: 10 },
        'def',
      ],
      request: GET,
      expected: { status: 200, statusText: 'OK', body: 'abcdef' },
    },
    {
      name: 'a chunked body split inside a chunk and inside a size line',
      steps: [
        'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nhe',
        { wait: 10 },
        'l\r\n2;ext=1\r',
        { wait: 10 },
        '\nlo\r\n0\r\n\r\n',
      ],
      request: GET,
      expected: { status: 200, statusText: 'OK', body: 'hello' },
    },
    {
      name: 'a body that ends when the app closes the connection',
      steps: ['HTTP/1.1 200 OK\r\n\r\nuntil close', 'end'],
      request: GET,
      expected: { status: 200, statusText: 'OK', body: 'until close' },
    },
    {
      name: 'a HEAD answer that names a length and sends no body',
      steps: ['HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\n'],
      request: { ...GET, method: 'HEAD' },
      expected: { status: 200, statusText: 'OK', body: '' },
    },
    {
      name: 'a 204 with no body',
      steps: ['HTTP/1.1 204 No Content\r\n\r\n'],
      request: GET,
      expected: { status: 204, statusText: 'No Content', body: '' },
    },
    {
      name: 'a 100 Continue before the answer',
      steps: ['HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 201 Created\r\nContent-Length: 2\r\n\r\nhi'],
      request: GET,
      expected: { status: 201, statusText: 'Created', body: 'hi' },
    },
    {
      name: 'a status line with no reason phrase',
      steps: ['HTTP/1.1 418\r\nContent-Length: 0\r\n\r\n'],
      request: GET,
      expected: { status: 418, statusText: '', body: '' },
    },
  ])('Medium: read $name', async ({ steps, request, expected }) => {
    const raw = await answered(steps, request);
    expect(raw.status).toBe(expected.status);
    expect(raw.statusText).toBe(expected.statusText);
    expect(raw.body.toString()).toBe(expected.body);
    expect(raw.bodyCut).toBe(false);
  });

  test.each([
    {
      name: 'a status line that is not HTTP',
      steps: ['SSH-2.0-OpenSSH\r\n\r\n'],
      expected: 'not an HTTP/1.x response',
    },
    {
      name: 'a header line with no colon',
      steps: ['HTTP/1.1 200 OK\r\nbroken header\r\n\r\n'],
      expected: 'malformed header line',
    },
    {
      name: 'a Content-Length that is not a number',
      steps: ['HTTP/1.1 200 OK\r\nContent-Length: abc\r\n\r\n'],
      expected: 'invalid Content-Length',
    },
    {
      name: 'a chunk size that is not hexadecimal',
      steps: ['HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\n'],
      expected: 'invalid chunk size',
    },
    {
      name: 'a connection closed halfway through a Content-Length body',
      steps: ['HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nabc', 'end'],
      expected: 'closed the connection before it finished answering',
    },
    {
      name: 'a connection closed before any answer',
      steps: ['end'],
      expected: 'closed the connection before it finished answering',
    },
    {
      name: 'a response head that never ends and passes 16 KB',
      steps: [`HTTP/1.1 200 OK\r\nX-Long: ${'a'.repeat(17 * 1024)}`],
      expected: 'response head over 16 KB',
    },
  ])('Medium: report $name as an error', async ({ steps, expected }) => {
    await expect(answered(steps)).rejects.toThrow(expected);
  });

  test('Medium: report an app that never answers once the time given has passed, not later', async () => {
    const startedAt = Date.now();
    await expect(answered([], GET, 150)).rejects.toThrow(
      'did not finish answering within 0.15 seconds',
    );
    expect(Date.now() - startedAt).toBeLessThan(2000);
  });

  test('Medium: stop reading at the read cap and flag the body as cut, with the size read', async () => {
    const piece = Buffer.alloc(256 * 1024, 97);
    const raw = await answered([
      `HTTP/1.1 200 OK\r\nContent-Length: ${4 * RESPONSE_READ_MAX_BYTES}\r\n\r\n`,
      piece,
      piece,
      piece,
      piece,
      piece,
    ]);
    expect(raw.bodyCut).toBe(true);
    expect(raw.bodyBytes).toBe(RESPONSE_READ_MAX_BYTES);
    expect(raw.body.length).toBe(RESPONSE_READ_MAX_BYTES);
    expect(raw.status).toBe(200);
  });

  test('Medium: send the request line, the hub Host, Connection: close, the given headers and a counted body', async () => {
    const peer = await talkTo(['HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n']);
    await exchangeOverSocket(
      peer.socket,
      {
        method: 'POST',
        path: '/items?x=1',
        host: '127.0.0.1:4321',
        headers: [['X-Trace', 'abc']],
        body: new TextEncoder().encode('{"a":"é"}'),
      },
      3000,
    );
    const text = peer.received();
    expect(
      text.startsWith('POST /items?x=1 HTTP/1.1\r\nHost: 127.0.0.1:4321\r\nConnection: close\r\n'),
    ).toBe(true);
    expect(text).toContain('\r\nX-Trace: abc\r\n');
    expect(text).toContain('\r\nContent-Length: 10\r\n\r\n');
    expect(text.endsWith('{"a":"Ã©"}')).toBe(true);
  });
});
