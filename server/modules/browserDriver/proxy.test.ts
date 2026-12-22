import { afterEach, describe, expect, test } from 'bun:test';
import { createConnection, createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { Duplex } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDriveProxy } from './proxy';
import type { DriveProxy } from './proxy';
import type { DialApp } from './reach';
import type { HostEntry } from './hostEntry';
import type { OutsideAccess } from './outsideConnect';

const proxies: Array<DriveProxy> = [];
const servers: Array<Server> = [];

afterEach(async () => {
  for (const proxy of proxies.splice(0)) await proxy.close();
  for (const server of servers.splice(0)) server.close();
});

const nothingOutside: OutsideAccess = {
  allowedHosts: async () => [],
  resolve: async () => {
    throw new Error('an outside name was resolved');
  },
  dial: () => {
    throw new Error('an outside host was dialled');
  },
  local: new Set(),
};

const startLoopback = async (
  dial: DialApp,
  outside: OutsideAccess = nothingOutside,
): Promise<DriveProxy> => startDriveProxy(dial, { kind: 'loopback' }, outside);

const echoServer = async (): Promise<number> => {
  const server = createServer((socket) => {
    socket.on('error', () => undefined);
    socket.once('data', (chunk) => socket.end(`app saw ${chunk.toString().split(' ')[0]}`));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen({ host: '127.0.0.1', port: 0 }, resolve));
  const address = server.address();
  return typeof address === 'object' && address !== null ? address.port : 0;
};

const dialDirect = async (port: number): Promise<Socket> =>
  new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.once('connect', () => resolve(socket));
    socket.once('error', reject);
  });

const askProxy = async (proxy: DriveProxy, request: string): Promise<string> =>
  new Promise((resolve) => {
    const client = createConnection({ host: '127.0.0.1', port: proxy.port ?? 0 });
    let received = '';
    client.on('data', (chunk) => {
      received += chunk.toString();
    });
    client.on('error', () => undefined);
    client.on('close', () => resolve(received));
    client.write(request);
  });

describe('startDriveProxy', () => {
  test('High: forwards a local http request to the dialled port with its head rewritten', async () => {
    const appPort = await echoServer();
    const dialled: Array<number> = [];
    const proxy = await startLoopback(async (port) => {
      dialled.push(port);
      return dialDirect(appPort);
    });
    proxies.push(proxy);
    const answer = await askProxy(proxy, 'GET http://localhost:3000/a HTTP/1.1\r\nHost: x\r\n\r\n');
    expect(answer).toBe('app saw GET');
    expect(dialled).toEqual([3000]);
  });

  test('High: opens a CONNECT tunnel to a local name, and only once the dial succeeded', async () => {
    const appPort = await echoServer();
    const proxy = await startLoopback(async () => dialDirect(appPort));
    proxies.push(proxy);
    const answer = await askProxy(proxy, 'CONNECT 127.0.0.1:4000 HTTP/1.1\r\n\r\nPING');
    expect(answer).toBe('HTTP/1.1 200 Connection Established\r\n\r\napp saw PING');
  });

  test.each(['example.com', '10.0.0.1', 'localhost.evil.test', '169.254.169.254'])(
    'refuses %s without dialling',
    async (host) => {
      const dialled: Array<number> = [];
      const proxy = await startLoopback(async (port) => {
        dialled.push(port);
        return dialDirect(1);
      });
      proxies.push(proxy);
      const answer = await askProxy(proxy, `GET http://${host}/ HTTP/1.1\r\n\r\n`);
      expect(answer).toStartWith('HTTP/1.1 403');
      expect(dialled).toEqual([]);
    },
  );

  test('High: answers 502 with the dial failure instead of hanging the browser', async () => {
    const proxy = await startLoopback(async (port) => {
      throw new Error(`Nothing listens on port ${port} inside the sandbox`);
    });
    proxies.push(proxy);
    const answer = await askProxy(proxy, 'GET http://localhost:5555/ HTTP/1.1\r\n\r\n');
    expect(answer).toStartWith('HTTP/1.1 502');
    expect(answer).toContain('Nothing listens on port 5555 inside the sandbox');
  });

  test('High: refuses a request that is not a proxy request', async () => {
    const proxy = await startLoopback(async () => dialDirect(1));
    proxies.push(proxy);
    expect(await askProxy(proxy, 'GET / HTTP/1.1\r\n\r\n')).toStartWith('HTTP/1.1 400');
  });

  test("High: serves a socket and opens no TCP port in the hub's network for it", async () => {
    const appPort = await echoServer();
    const directory = mkdtempSync(join(tmpdir(), 'drive-proxy-'));
    const path = join(directory, 'proxy.sock');
    const proxy = await startDriveProxy(
      async () => dialDirect(appPort),
      { kind: 'socket', path },
      nothingOutside,
    );
    proxies.push(proxy);
    const answer = await new Promise<string>((resolve) => {
      const client = createConnection({ path });
      let received = '';
      client.on('data', (chunk) => {
        received += chunk.toString();
      });
      client.on('close', () => resolve(received));
      client.write('GET http://localhost:3000/a HTTP/1.1\r\nHost: x\r\n\r\n');
    });
    rmSync(directory, { recursive: true, force: true });
    expect(proxy.port).toBeNull();
    expect(answer).toBe('app saw GET');
  });

  test('High: cuts off the queued tail of a large app response when the app closes before the browser has read it', async () => {
    const queuedBytes = 16 * 1024 * 1024;
    let sent = false;
    const app = new Duplex({
      allowHalfOpen: false,
      read() {
        if (sent) return;
        sent = true;
        this.push(Buffer.alloc(queuedBytes));
        this.push(null);
      },
      write: (_chunk, _encoding, done) => done(),
    });
    const appClosed = new Promise<void>((resolve) => app.once('close', () => resolve()));
    const proxy = await startLoopback(async () => app as unknown as Socket);
    proxies.push(proxy);
    const client = createConnection({ host: '127.0.0.1', port: proxy.port ?? 0 });
    client.pause();
    client.on('error', () => undefined);
    client.write('GET http://localhost:3000/big.js HTTP/1.1\r\nHost: x\r\n\r\n');
    await appClosed;
    const received = await new Promise<number>((resolve) => {
      let bytes = 0;
      client.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
      });
      client.on('close', () => resolve(bytes));
      client.resume();
    });
    expect(received).toBe(queuedBytes);
  });
});

describe('startDriveProxy outside hosts', () => {
  const OUTSIDE_ADDRESS = '93.184.216.34';

  interface Outside {
    access: OutsideAccess;
    resolved: Array<string>;
    dialled: Array<string>;
  }

  const outsideOf = (
    entries: Array<HostEntry>,
    answers: Record<string, Array<string>>,
    appPort: number,
  ): Outside => {
    const outside: Outside = { access: nothingOutside, resolved: [], dialled: [] };
    outside.access = {
      allowedHosts: async () => entries,
      resolve: async (host) => {
        outside.resolved.push(host);
        return answers[host] ?? [];
      },
      dial: (address, port) => {
        outside.dialled.push(`${address}:${port}`);
        return createConnection({ host: '127.0.0.1', port: appPort });
      },
      local: new Set(),
    };
    return outside;
  };

  test('High: tunnels CONNECT to a listed host, dialling the one address it checked', async () => {
    const appPort = await echoServer();
    const outside = outsideOf(
      [{ host: 'dev.talodeals.com', port: 443 }],
      { 'dev.talodeals.com': [OUTSIDE_ADDRESS] },
      appPort,
    );
    const proxy = await startLoopback(async () => dialDirect(1), outside.access);
    proxies.push(proxy);
    const answer = await askProxy(proxy, 'CONNECT dev.talodeals.com:443 HTTP/1.1\r\n\r\nPING');
    expect(answer).toBe('HTTP/1.1 200 Connection Established\r\n\r\napp saw PING');
    expect(outside.resolved).toEqual(['dev.talodeals.com']);
    expect(outside.dialled).toEqual([`${OUTSIDE_ADDRESS}:443`]);
  });

  test('High: a wildcard entry tunnels its apex and a deep subdomain and nothing that only ends alike', async () => {
    const appPort = await echoServer();
    const names = ['example.com', 'a.b.example.com', 'evilexample.com'];
    const outside = outsideOf(
      [{ host: '*.example.com', port: 443 }],
      Object.fromEntries(names.map((name) => [name, [OUTSIDE_ADDRESS]])),
      appPort,
    );
    const proxy = await startLoopback(async () => dialDirect(1), outside.access);
    proxies.push(proxy);
    const answers = await Promise.all(
      names.map(async (name) => askProxy(proxy, `CONNECT ${name}:443 HTTP/1.1\r\n\r\nPING`)),
    );
    expect(answers[0]).toStartWith('HTTP/1.1 200');
    expect(answers[1]).toStartWith('HTTP/1.1 200');
    expect(answers[2]).toStartWith('HTTP/1.1 403');
    expect(outside.resolved).not.toContain('evilexample.com');
  });

  test.each([
    ['unlisted host', 'CONNECT other.talodeals.com:443 HTTP/1.1\r\n\r\n'],
    ['listed host on another port', 'CONNECT dev.talodeals.com:8443 HTTP/1.1\r\n\r\n'],
    ['listed host over plain http', 'GET http://dev.talodeals.com/ HTTP/1.1\r\n\r\n'],
  ])('High: refuses a %s without resolving or dialling', async (_name, request) => {
    const outside = outsideOf(
      [{ host: 'dev.talodeals.com', port: 443 }],
      { 'dev.talodeals.com': [OUTSIDE_ADDRESS], 'other.talodeals.com': [OUTSIDE_ADDRESS] },
      1,
    );
    const proxy = await startLoopback(async () => dialDirect(1), outside.access);
    proxies.push(proxy);
    expect(await askProxy(proxy, request)).toStartWith('HTTP/1.1 403');
    expect(outside.resolved).toEqual([]);
    expect(outside.dialled).toEqual([]);
  });

  test.each([
    ['loopback', ['127.0.0.1']],
    ['private 10/8', ['10.1.2.3']],
    ['private 192.168/16', ['192.168.1.20']],
    ['private 172.16/12', ['172.20.0.5']],
    ['link-local metadata', ['169.254.169.254']],
    ['IPv6 loopback', ['::1']],
    ['IPv6 unique-local', ['fd00::5']],
    ['IPv4-mapped private', ['::ffff:10.0.0.1']],
    ['one private among public', [OUTSIDE_ADDRESS, '10.0.0.1']],
    ['no address', []],
  ])(
    'High: a listed name resolving to %s is refused and never dialled',
    async (_name, addresses) => {
      const outside = outsideOf(
        [
          { host: 'dev.talodeals.com', port: 443 },
          { host: '*.example.com', port: 443 },
        ],
        { 'dev.talodeals.com': addresses, 'sub.example.com': addresses },
        1,
      );
      const proxy = await startLoopback(async () => dialDirect(1), outside.access);
      proxies.push(proxy);
      for (const name of ['dev.talodeals.com', 'sub.example.com']) {
        const answer = await askProxy(proxy, `CONNECT ${name}:443 HTTP/1.1\r\n\r\n`);
        expect(answer).toStartWith('HTTP/1.1 403');
      }
      expect(outside.dialled).toEqual([]);
    },
  );

  test("High: the container's own address is refused even when public", async () => {
    const outside = outsideOf(
      [{ host: 'dev.talodeals.com', port: 443 }],
      { 'dev.talodeals.com': [OUTSIDE_ADDRESS] },
      1,
    );
    const proxy = await startLoopback(async () => dialDirect(1), {
      ...outside.access,
      local: new Set([OUTSIDE_ADDRESS]),
    });
    proxies.push(proxy);
    const answer = await askProxy(proxy, 'CONNECT dev.talodeals.com:443 HTTP/1.1\r\n\r\n');
    expect(answer).toStartWith('HTTP/1.1 403');
    expect(outside.dialled).toEqual([]);
  });

  test('High: a list edit applies to the next request of an open proxy', async () => {
    const appPort = await echoServer();
    const entries: Array<HostEntry> = [];
    const outside = outsideOf(entries, { 'dev.talodeals.com': [OUTSIDE_ADDRESS] }, appPort);
    const proxy = await startLoopback(async () => dialDirect(1), outside.access);
    proxies.push(proxy);
    const request = 'CONNECT dev.talodeals.com:443 HTTP/1.1\r\n\r\nPING';
    expect(await askProxy(proxy, request)).toStartWith('HTTP/1.1 403');
    entries.push({ host: 'dev.talodeals.com', port: 443 });
    expect(await askProxy(proxy, request)).toStartWith('HTTP/1.1 200');
    entries.length = 0;
    expect(await askProxy(proxy, request)).toStartWith('HTTP/1.1 403');
  });

  test('High: answers 502 when the list cannot be read, instead of letting the host through', async () => {
    const proxy = await startLoopback(async () => dialDirect(1), {
      ...nothingOutside,
      allowedHosts: async () => {
        throw new Error('database down');
      },
    });
    proxies.push(proxy);
    const answer = await askProxy(proxy, 'CONNECT dev.talodeals.com:443 HTTP/1.1\r\n\r\n');
    expect(answer).toStartWith('HTTP/1.1 502');
  });
});
