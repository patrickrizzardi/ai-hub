import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createConnection } from 'node:net';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { until } from './polling';

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
});

afterAll(async () => {
  await h.stop();
});

interface Exchange {
  head: string;
  closedByServer: boolean;
}

const exchange = async (requestLine: string, extraHeaders: Array<string>): Promise<Exchange> => {
  const { port } = new URL(h.baseUrl);
  let received = '';
  let closedByServer = false;
  const socket = createConnection({ host: '127.0.0.1', port: Number(port) });
  socket.on('data', (chunk) => {
    received += chunk.toString('latin1');
  });
  socket.on('close', () => {
    closedByServer = true;
  });
  socket.on('error', () => undefined);
  await new Promise<void>((resolve) => {
    socket.once('connect', resolve);
  });
  socket.write(
    [requestLine, `Host: 127.0.0.1:${port}`, ...extraHeaders, 'Content-Length: 0', '', ''].join(
      '\r\n',
    ),
  );
  await until(() => received.includes('\r\n\r\n'), { unlimited: true, intervalMs: 10 });
  await Bun.sleep(300);
  socket.destroy();
  return { head: received.slice(0, received.indexOf('\r\n\r\n')), closedByServer };
};

describe('a response that ends the connection says so', () => {
  const requests: Array<[string, string]> = [
    ['answered by a route', 'GET /api/v1/health HTTP/1.1'],
    ['refused as unsigned', 'GET /api/v1/auth/me HTTP/1.1'],
    ['no such path', 'GET /api/v1/nothing-here HTTP/1.1'],
    ['refused for its origin', 'POST /api/v1/auth/logout HTTP/1.1'],
  ];

  test.each(requests)('Medium: ECONNRESET on a reused connection, %s', async (_name, line) => {
    const { head, closedByServer } = await exchange(line, ['Origin: http://evil.test']);
    const announcesClose = /^connection:\s*close\s*$/im.test(head);
    expect(announcesClose || !closedByServer).toBe(true);
  });
});
