import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { Duplex } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_CONNECTIONS, openEgress } from './egress';
import { HEAD_MAX_BYTES } from './proxyRequest';
import type { Dial, Egress, Resolve } from './egress';

/*
 * The hub-side egress (egress.ts) driven over its unix sockets, as the relay inside a sandbox
 * drives it. The resolver and the dialer are the network boundary, so they are replaced: names
 * resolve from the table below, and a dial to the one public address the table hands out lands on
 * a stand-in upstream on loopback. The policy itself is the production one, unchanged, so the
 * public path is proven without letting the proxy reach loopback. What a real sandbox can reach
 * is proven in server/test/sandbox-egress.test.ts. High tier (the sandbox's boundary).
 */

const PUBLIC = '93.184.215.14';
const NAMES: Record<string, ReadonlyArray<string>> = {
  'public.example.com': [PUBLIC],
  'mixed.example.com': [PUBLIC, '10.0.0.5'],
  'private.example.com': ['192.168.64.3'],
  'mapped.example.com': ['::ffff:127.0.0.1'],
};

let dir = '';
let upstream: Server;
let upstreamPort = 0;
let web: ReturnType<typeof Bun.serve>;
const resolved: Array<string> = [];
const dialled: Array<string> = [];

const resolve: Resolve = async (host) => {
  resolved.push(host);
  const addresses = NAMES[host];
  if (addresses === undefined) throw new Error('ENOTFOUND');
  return addresses;
};

// the one public address lands on the stand-in for its port: 443 the echo server, 80 the web one
const dial: Dial = (host, port) => {
  dialled.push(`${host}:${port}`);
  if (host !== PUBLIC) return createConnection({ host, port });
  return createConnection({
    host: '127.0.0.1',
    port: port === 80 ? (web.port ?? 0) : upstreamPort,
  });
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'egress-test-'));
  upstream = createServer((socket) => {
    socket.on('data', (chunk) => socket.write(`echo:${chunk.toString()}`));
    socket.on('error', () => undefined);
  });
  await new Promise<void>((ready) => upstream.listen(0, '127.0.0.1', ready));
  const address = upstream.address();
  upstreamPort = typeof address === 'object' && address !== null ? address.port : 0;
  web = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async (request) =>
      new Response(
        `${request.headers.get('host')} ${new URL(request.url).pathname}${new URL(request.url).search}${request.method === 'POST' ? ` ${await request.text()}` : ''}`,
      ),
  });
});

afterAll(() => {
  upstream.close();
  void web.stop(true);
  rmSync(dir, { recursive: true, force: true });
});

const fresh = async (
  name: string,
  services: Parameters<typeof openEgress>[1] = [],
): Promise<Egress> => {
  const egress = openEgress(mkdtempSync(join(dir, `${name}-`)), services, { resolve, dial });
  await egress.ready;
  return egress;
};

// Sends `text` to the socket and gathers what comes back until it holds `until` or the socket closes.
const exchange = (path: string, text: string, until?: string): Promise<string> =>
  new Promise((done) => {
    let got = '';
    const socket = createConnection({ path }, () => socket.write(text));
    socket.on('data', (chunk) => {
      got += chunk.toString();
      if (until !== undefined && got.includes(until)) {
        socket.destroy();
        done(got);
      }
    });
    socket.on('error', () => undefined);
    socket.on('close', () => {
      done(got);
    });
  });

describe('the egress proxy', () => {
  let egress: Egress;
  beforeAll(async () => {
    egress = await fresh('proxy');
  });
  afterAll(() => {
    egress.close();
  });

  // Bug caught: the public path broken (no 200 before the tunnel, early bytes after the head
  // lost, a plain-HTTP request forwarded with the agent's Host header or not at all), or the
  // proxy resolving the name a second time or dialling anything but the address it checked.
  test('tunnels and forwards to a public host, dialling the address it checked', async () => {
    resolved.length = 0;
    dialled.length = 0;
    const tunnel = await exchange(
      egress.network.proxy.socket,
      'CONNECT public.example.com:443 HTTP/1.1\r\nHost: public.example.com:443\r\n\r\nhello',
      'echo:hello',
    );
    expect(tunnel).toBe('HTTP/1.1 200 Connection Established\r\n\r\necho:hello');
    const page = await exchange(
      egress.network.proxy.socket,
      'GET http://public.example.com/x?y=1 HTTP/1.1\r\nHost: 127.0.0.1:3200\r\n\r\n',
    );
    expect(page.split('\r\n\r\n')[1]).toBe('public.example.com /x?y=1');
    expect([resolved, dialled]).toEqual([
      ['public.example.com', 'public.example.com'],
      [`${PUBLIC}:443`, `${PUBLIC}:80`],
    ]);
  });

  // Bug caught: a plain-HTTP request's body (the bytes after the head, sent with it) dropped instead
  // of forwarded to the upstream.
  test('forwards a plain-HTTP request body', async () => {
    const page = await exchange(
      egress.network.proxy.socket,
      'POST http://public.example.com/p HTTP/1.1\r\nContent-Length: 5\r\n\r\nhello',
    );
    expect(page.split('\r\n\r\n')[1]).toBe('public.example.com /p hello');
  });

  // Bug caught: a request head with no end buffered without limit, or answered with anything but
  // 431 once it passes HEAD_MAX_BYTES.
  test('a head past its limit with no blank line answers 431', async () => {
    const reply = await exchange(
      egress.network.proxy.socket,
      `GET http://public.example.com/ HTTP/1.1\r\nX-Pad: ${'a'.repeat(HEAD_MAX_BYTES)}`,
    );
    expect(reply.split(' ')[1]).toBe('431');
  });

  // Bug caught: the agent's target written into the hub's log as it is, so a line feed or an
  // escape sequence in it forges or hides log lines.
  test('a refused target is logged quoted', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await exchange(
        egress.network.proxy.socket,
        'CONNECT x\nSandbox\u001b[2Kevil.example.com:443 HTTP/1.1\r\n\r\n',
      );
      expect(warn.mock.calls.map(([line]) => String(line))).toEqual([
        'Sandbox egress refused "x\\nSandbox\\u001b[2Kevil.example.com:443": not a host name',
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  // Bug caught: a name with one private address among public ones, a private or wrapped-loopback
  // name, a literal address, a compose service name, or a port other than 443 and 80 (ssh, SMTP,
  // a database, through CONNECT or plain HTTP) let through; a refusal that hangs or answers without
  // its reason; a refused request that still dials out; or a name or port refused only after the
  // name was resolved.
  test.each([
    ['CONNECT mixed.example.com:443', '403', 'resolves to a private address', true],
    ['CONNECT private.example.com:443', '403', 'resolves to a private address', true],
    ['GET http://mapped.example.com/', '403', 'resolves to a loopback address', true],
    ['CONNECT 127.0.0.1:443', '403', 'an address, not a host name', false],
    ['GET http://169.254.169.254/latest/meta-data/', '403', 'an address, not a host name', false],
    ['CONNECT postgres:443', '403', 'not a fully qualified host name', false],
    ['CONNECT public.example.com:22', '403', 'port 22 is not one of 443, 80', false],
    ['CONNECT public.example.com:5432', '403', 'port 5432 is not one of 443, 80', false],
    ['GET http://public.example.com:25/', '403', 'port 25 is not one of 443, 80', false],
    ['CONNECT nowhere.example.com:443', '502', 'could not be reached', true],
    ['GET https://public.example.com/', '400', 'HTTPS goes through CONNECT', false],
    ['GET /', '400', 'Not a proxy request', false],
  ])('%s answers %s', async (line, status, reason, asked) => {
    dialled.length = 0;
    resolved.length = 0;
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const reply = await exchange(
        egress.network.proxy.socket,
        `${line} HTTP/1.1\r\nHost: x\r\n\r\n`,
      );
      expect(reply.split(' ')[1]).toBe(status);
      expect(reply).toContain(reason);
      expect(dialled).toEqual([]);
      expect(resolved.length > 0).toBe(asked);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("the egress's bounds and lifetime", () => {
  // Bug caught: no bound on open connections, so one agent can hold every descriptor the hub has.
  test(`a launch's connection past ${MAX_CONNECTIONS} is answered 503`, async () => {
    const egress = await fresh('bound');
    const held: Array<Socket> = [];
    try {
      await Promise.all(
        Array.from(
          { length: MAX_CONNECTIONS },
          () =>
            new Promise<void>((ready) => {
              held.push(createConnection({ path: egress.network.proxy.socket }, ready));
            }),
        ),
      );
      const reply = await exchange(
        egress.network.proxy.socket,
        'CONNECT public.example.com:443 HTTP/1.1\r\n\r\n',
      );
      expect(reply.split(' ')[1]).toBe('503');
    } finally {
      for (const socket of held) socket.destroy();
      egress.close();
    }
  });

  // Bug caught: closing a launch's egress leaving its sockets listening or on disk, or an open
  // connection (a service pipe or a proxied tunnel, and the upstream behind it) alive after the
  // agent is gone.
  test('close ends every connection and removes every socket', async () => {
    let onAccept: (socket: Socket) => void = () => undefined;
    const accepted = new Promise<Socket>((done) => {
      onAccept = done;
    });
    const service = createServer((socket) => {
      socket.on('error', () => undefined);
      onAccept(socket);
    });
    await new Promise<void>((ready) => service.listen(0, '127.0.0.1', ready));
    const address = service.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const egress = await fresh('close', [
      { sandboxPort: 15432, target: { host: 'localhost', port } },
    ]);
    const [route] = egress.network.services;
    const closed = (socket: Socket): Promise<void> =>
      new Promise((done) => {
        if (socket.destroyed) done();
        else socket.once('close', () => done());
      });
    try {
      const pipe = createConnection({ path: route?.socket ?? '' });
      const tunnel = createConnection({ path: egress.network.proxy.socket });
      for (const socket of [pipe, tunnel]) socket.on('error', () => undefined);
      tunnel.write('CONNECT public.example.com:443 HTTP/1.1\r\n\r\n');
      await new Promise<void>((ready) => tunnel.once('data', () => ready()));
      const behind = await accepted;
      egress.close();
      await Promise.all([closed(pipe), closed(tunnel), closed(behind)]);
      expect([egress.network.proxy.socket, route?.socket ?? ''].filter(existsSync)).toEqual([]);
      const late = await new Promise<string>((done) => {
        const socket = createConnection({ path: egress.network.proxy.socket });
        socket.on('error', (error: NodeJS.ErrnoException) => done(error.code ?? 'error'));
        socket.on('connect', () => done('connected'));
      });
      expect(late).toBe('ENOENT');
    } finally {
      service.close();
    }
  });

  test('High: an upstream still flushing after its client closed outlives close', async () => {
    const service = createServer({ pauseOnConnect: true }, (socket) => {
      socket.on('error', () => undefined);
    });
    await new Promise<void>((ready) => service.listen(0, '127.0.0.1', ready));
    const address = service.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const upstreams: Array<Socket> = [];
    const egress = openEgress(
      mkdtempSync(join(dir, 'flushing-')),
      [{ sandboxPort: 15432, target: { host: '127.0.0.1', port } }],
      {
        resolve,
        dial: (host, dialPort) => {
          const socket = createConnection({ host, port: dialPort });
          upstreams.push(socket);
          return socket;
        },
      },
    );
    await egress.ready;
    const pipe = createConnection({ path: egress.network.services[0]?.socket ?? '' });
    pipe.on('error', () => undefined);
    const queuedUpstream = (): number => upstreams[0]?.writableLength ?? 0;
    const upstreamStalled = async (): Promise<boolean> => {
      if (queuedUpstream() === 0) return false;
      await Bun.sleep(50);
      return queuedUpstream() > 0;
    };
    try {
      while (!(await upstreamStalled())) {
        pipe.write(Buffer.alloc(16 * 1024));
        await Bun.sleep(1);
      }
      await new Promise<void>((done) => {
        pipe.once('close', () => done());
        pipe.end();
      });
      egress.close();
      expect(upstreams.map((socket) => socket.destroyed)).toEqual([true]);
    } finally {
      for (const socket of [pipe, ...upstreams]) socket.destroy();
      service.close();
    }
  });

  test('High: cuts off the queued tail of a large service response when the service closes before the sandbox has read it', async () => {
    const queuedBytes = 16 * 1024 * 1024;
    let sent = false;
    const service = new Duplex({
      allowHalfOpen: false,
      read() {
        if (sent) return;
        sent = true;
        this.push(Buffer.alloc(queuedBytes));
        this.push(null);
      },
      write: (_chunk, _encoding, done) => done(),
    });
    const serviceClosed = new Promise<void>((done) => service.once('close', () => done()));
    const egress = openEgress(
      mkdtempSync(join(dir, 'queued-tail-')),
      [{ sandboxPort: 15432, target: { host: '127.0.0.1', port: 1 } }],
      {
        resolve,
        dial: () => {
          setImmediate(() => service.emit('connect'));
          return service as unknown as Socket;
        },
      },
    );
    await egress.ready;
    const pipe = createConnection({ path: egress.network.services[0]?.socket ?? '' });
    pipe.pause();
    pipe.on('error', () => undefined);
    try {
      await serviceClosed;
      const received = await new Promise<number>((done) => {
        let bytes = 0;
        pipe.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
        });
        pipe.on('close', () => done(bytes));
        pipe.resume();
      });
      expect(received).toBe(queuedBytes);
    } finally {
      pipe.destroy();
      egress.close();
    }
  });
});
