import { lookup } from 'node:dns/promises';
import { readFileSync, rmSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import type { EgressNetwork } from './bwrap';
import { canonicalAddress, chooseDestination, hostRefusal, portRefusal } from './policy';
import { HEAD_MAX_BYTES, parseProxyRequest } from './proxyRequest';
import { joinSockets } from './relay';

/*
 * The hub-side half of a sandboxed agent's network (claude/confine.ts). The agent runs in a
 * network namespace of its own with loopback only (sandbox/bwrap.ts, `network` an EgressNetwork), and the
 * one way out is the unix sockets this module listens on, in the launch's own directory, which
 * the sandbox binds in read-only. They are served here, in the hub process and its network:
 *  - proxy.sock: an HTTP proxy, CONNECT for HTTPS and absolute-form requests for plain HTTP
 *    (proxyRequest.ts), to ports 443 and 80 only (policy.ts EGRESS_PORTS). It resolves the name
 *    itself, asks policy.ts whether every address is public, and connects to the exact address it
 *    checked. A refusal answers 403 with the reason in the body and a line in the hub's log naming
 *    the host and port (JSON-quoted, since the agent wrote them), so a tool that fails shows why
 *    instead of hanging. A redirect a public host answers with is the client's next request
 *    and meets the same check;
 *  - svc-<n>.sock: a raw pipe to one service the caller allowed for this launch, dialled by its
 *    host name, resolved again on every connection, so a service container that comes back on a
 *    new address still works. No policy applies: the hub chose the target, and it is private by
 *    nature.
 * Inside the sandbox, sandbox/relay.ts listens on 127.0.0.1 ports and forwards each to its socket.
 *
 * Bounded per launch: at most MAX_CONNECTIONS open at once (the next is answered 503, or closed
 * for a service), a request head within HEAD_TIMEOUT_MS and HEAD_MAX_BYTES, a name resolved and
 * connected within CONNECT_TIMEOUT_MS (504 past it, 502 when the connection fails), and a proxied
 * connection closed after IDLE_TIMEOUT_MS with no bytes either way. A service pipe has no idle
 * limit, since a database client's pooled connection sits idle by design.
 *
 * close() stops listening, destroys every open connection and removes the socket files; the
 * caller removes the directory with the rest of the launch's scratch.
 */

export const PROXY_PORT = 3128;
export const MAX_CONNECTIONS = 256;
export const HEAD_TIMEOUT_MS = 30_000;
export const CONNECT_TIMEOUT_MS = 10_000;
export const IDLE_TIMEOUT_MS = 10 * 60_000;

// a unix socket path longer than this cannot be bound (sun_path is 108 bytes with its NUL)
const SOCKET_PATH_MAX = 107;

// the in-sandbox relay (sandbox/relay.ts), bound into the sandbox read-only at this path
export const RELAY_SCRIPT = join(import.meta.dir, 'relay.ts');

// One service an agent may reach for this launch: 127.0.0.1:sandboxPort inside, target outside.
export interface ServiceRoute {
  sandboxPort: number;
  target: { host: string; port: number };
}

// Every address the proxy got for a name.
export type Resolve = (host: string) => Promise<ReadonlyArray<string>>;
// Opens a TCP connection; host is an address the policy allowed, or a service's name.
export type Dial = (host: string, port: number) => Socket;

export interface EgressOptions {
  resolve?: Resolve;
  dial?: Dial;
}

export interface Egress {
  network: EgressNetwork;
  // settles once every socket listens (or failed to, logged); the relay retries until then, so a
  // launch need not wait on it
  ready: Promise<void>;
  close: () => void;
}

export const defaultResolve: Resolve = async (host) =>
  (await lookup(host, { all: true })).map(({ address }) => address);

export const defaultDial: Dial = (host, port) => createConnection({ host, port });

const isPort = (port: number, low: number): boolean =>
  Number.isInteger(port) && port >= low && port <= 65535;

/*
 * Throws unless every route is usable: each sandbox port an integer from 1024 to 65535 (the relay
 * holds no capability, so it cannot bind below 1024), none the proxy's and no two the same, and
 * each target a host name or address with a port from 1 to 65535.
 */
export const checkServiceRoutes = (services: ReadonlyArray<ServiceRoute>): void => {
  const seen = new Set<number>([PROXY_PORT]);
  for (const { sandboxPort, target } of services) {
    if (!isPort(sandboxPort, 1024) || seen.has(sandboxPort)) {
      throw new Error(`A service's sandbox port ${sandboxPort} is not a free port from 1024 up`);
    }
    seen.add(sandboxPort);
    if (target.host === '' || !isPort(target.port, 1)) {
      throw new Error(`A service's target ${target.host}:${target.port} is not a host and port`);
    }
  }
};

// The container's gateways, from the kernel's IPv4 routing table (little-endian hex).
const gateways = (): Array<string> => {
  try {
    return readFileSync('/proc/net/route', 'utf8')
      .split('\n')
      .slice(1)
      .map((line) => line.split('\t')[2] ?? '')
      .filter((hex) => /^[0-9A-F]{8}$/i.test(hex) && hex !== '00000000')
      .map((hex) => [6, 4, 2, 0].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)).join('.'));
  } catch {
    return [];
  }
};

// The container's own addresses and its gateways, which the proxy refuses whatever their range.
export const localAddresses = (): ReadonlySet<string> =>
  new Set(
    [
      ...Object.values(networkInterfaces()).flatMap((list) =>
        (list ?? []).map(({ address }) => address),
      ),
      ...gateways(),
    ]
      .map(canonicalAddress)
      .filter((address) => address !== null),
  );

const STATUS_TEXT: Record<number, string> = {
  400: 'Bad Request',
  403: 'Forbidden',
  408: 'Request Timeout',
  431: 'Request Header Fields Too Large',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
};

export const answer = (client: Socket, status: number, text: string): void => {
  const body = `${text}\n`;
  client.end(
    `HTTP/1.1 ${status} ${STATUS_TEXT[status] ?? ''}\r\nContent-Type: text/plain; charset=utf-8\r\n` +
      `Content-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
  );
};

// gone: the client closed before the upstream connected, so there is no one to answer
export type Failure = 'refused' | 'unreachable' | 'timeout' | 'gone';

/*
 * Opens the upstream for `client` (open may resolve a name first), then hands it on connected;
 * a refusal, a failure or CONNECT_TIMEOUT_MS first reports that instead. The deadline covers name
 * resolution too. A client that goes away first cancels it, so no upstream is left connecting for it.
 */
export const connectFor = (
  client: Socket,
  open: () => Promise<Socket | string> | Socket,
  onConnected: (upstream: Socket) => void,
  onFailed: (failure: Failure, detail: string) => void,
): void => {
  let settled = false;
  let upstream: Socket | null = null;
  const fail = (failure: Failure, detail = ''): void => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    upstream?.destroy();
    onFailed(failure, detail);
  };
  const timer = setTimeout(() => {
    fail('timeout');
  }, CONNECT_TIMEOUT_MS);
  client.once('close', () => {
    fail('gone');
  });
  // a throw in open, sync or not, is a failure like any other
  Promise.resolve()
    .then(open)
    .then(
      (opened) => {
        if (typeof opened === 'string') {
          fail('refused', opened);
          return;
        }
        upstream = opened;
        if (settled) {
          opened.destroy();
          return;
        }
        opened.once('error', () => {
          fail('unreachable');
        });
        opened.once('connect', () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          onConnected(opened);
        });
      },
      () => {
        fail('unreachable');
      },
    );
};

type CountInConnection = (socket: Socket) => void;

export interface ProxyDeps {
  resolve: Resolve;
  dial: Dial;
  local: ReadonlySet<string>;
}

// Where an allowed request goes: the checked address dialled, or why it is refused.
export const openChecked =
  (host: string, port: number, { resolve, dial, local }: ProxyDeps) =>
  async (): Promise<Socket | string> => {
    const verdict = chooseDestination(host, await resolve(host.replace(/\.$/, '')), local);
    return verdict.allowed ? dial(verdict.address, port) : verdict.reason;
  };

// Serves one connection to proxy.sock, from its first byte to the end of the tunnel.
const serveProxy = (
  client: Socket,
  deps: ProxyDeps,
  countInConnection: CountInConnection,
): void => {
  let head = Buffer.alloc(0);
  const headTimer = setTimeout(() => {
    client.off('data', onData);
    answer(client, 408, 'No complete request head arrived in time');
  }, HEAD_TIMEOUT_MS);
  client.once('close', () => {
    clearTimeout(headTimer);
  });
  const onData = (chunk: Buffer): void => {
    head = Buffer.concat([head, chunk]);
    const end = head.indexOf('\r\n\r\n');
    if (end < 0 && head.length <= HEAD_MAX_BYTES) return;
    client.off('data', onData);
    client.pause();
    clearTimeout(headTimer);
    if (end < 0 || end > HEAD_MAX_BYTES) {
      answer(client, 431, 'The request head is too large');
      return;
    }
    const request = parseProxyRequest(head.subarray(0, end).toString('latin1'));
    if (request.kind === 'bad') {
      answer(client, 400, request.reason);
      return;
    }
    const where = `${request.host}:${request.port}`;
    // quoted for the log: the target is the agent's, and a line break or an escape in it would
    // forge or hide hub log lines
    const logged = JSON.stringify(where);
    const refuse = (reason: string): void => {
      console.warn(`Sandbox egress refused ${logged}: ${reason}`);
      answer(client, 403, `${where} is refused: ${reason}`);
    };
    // a port or a name that is not allowed is refused before anything is asked of the resolver
    const earlyRefusal = portRefusal(request.port) ?? hostRefusal(request.host);
    if (earlyRefusal !== null) {
      refuse(earlyRefusal);
      return;
    }
    const rest = head.subarray(end + 4);
    const first =
      request.kind === 'forward'
        ? Buffer.concat([Buffer.from(request.head, 'latin1'), rest])
        : rest;
    connectFor(
      client,
      openChecked(request.host, request.port, deps),
      (upstream) => {
        if (request.kind === 'connect') client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (first.length > 0) upstream.write(first);
        countInConnection(upstream);
        joinSockets(client, upstream, IDLE_TIMEOUT_MS);
        client.resume();
      },
      (failure, detail) => {
        if (failure === 'gone') return;
        if (failure === 'refused') {
          refuse(detail);
          return;
        }
        console.warn(`Sandbox egress could not reach ${logged} (${failure})`);
        if (failure === 'timeout') answer(client, 504, `${where} did not answer in time`);
        else answer(client, 502, `${where} could not be reached`);
      },
    );
  };
  client.on('data', onData);
};

// Serves one connection to a service's socket: a raw pipe to its target, dialled by name.
const servePipe = (
  client: Socket,
  route: ServiceRoute,
  dial: Dial,
  countInConnection: CountInConnection,
): void => {
  client.pause();
  connectFor(
    client,
    () => dial(route.target.host, route.target.port),
    (upstream) => {
      countInConnection(upstream);
      joinSockets(client, upstream, null);
      client.resume();
    },
    () => {
      client.destroy();
    },
  );
};

// Settles once the server listens or has failed to (the failure is logged where it happens).
const listenSettled = async (server: Server): Promise<void> =>
  new Promise((resolve) => {
    if (server.listening) {
      resolve();
      return;
    }
    server.once('listening', () => {
      resolve();
    });
    server.once('error', () => {
      resolve();
    });
  });

/*
 * Starts the sockets for one launch in dir (an empty directory the caller owns): proxy.sock and
 * one svc-<n>.sock per route, in order. Returns at once, listening already under way.
 */
export const openEgress = (
  dir: string,
  services: ReadonlyArray<ServiceRoute>,
  { resolve = defaultResolve, dial = defaultDial }: EgressOptions = {},
): Egress => {
  checkServiceRoutes(services);
  const proxySocket = join(dir, 'proxy.sock');
  const serviceSockets = services.map((_, index) => join(dir, `svc-${index}.sock`));
  const paths = [proxySocket, ...serviceSockets];
  if (paths.some((path) => Buffer.byteLength(path) > SOCKET_PATH_MAX)) {
    throw new Error(`The egress directory ${dir} is too long a path for a unix socket`);
  }
  const open = new Set<Set<Socket>>();
  let closed = false;
  const deps: ProxyDeps = { resolve, dial, local: localAddresses() };
  const tracked =
    (
      serve: (client: Socket, countInConnection: CountInConnection) => void,
      onFull: (client: Socket) => void,
    ) =>
    (client: Socket): void => {
      client.on('error', () => undefined);
      if (open.size >= MAX_CONNECTIONS) {
        onFull(client);
        return;
      }
      const connection = new Set<Socket>();
      open.add(connection);
      const countInConnection: CountInConnection = (socket) => {
        connection.add(socket);
        socket.once('close', () => {
          connection.delete(socket);
          if (connection.size === 0) open.delete(connection);
        });
      };
      countInConnection(client);
      serve(client, countInConnection);
    };
  const servers = [
    createServer(
      tracked(
        (client, countInConnection) => {
          serveProxy(client, deps, countInConnection);
        },
        (client) => {
          answer(client, 503, `This launch already has ${MAX_CONNECTIONS} connections open`);
        },
      ),
    ),
    ...services.map((route) =>
      createServer(
        tracked(
          (client, countInConnection) => {
            servePipe(client, route, dial, countInConnection);
          },
          (client) => {
            client.destroy();
          },
        ),
      ),
    ),
  ];
  servers.forEach((server, index) => {
    server.on('error', (error) => {
      console.error(`Sandbox egress socket ${paths[index] ?? ''} failed`, error);
    });
    server.listen(paths[index]);
  });
  return {
    network: {
      dir,
      relay: RELAY_SCRIPT,
      proxy: { port: PROXY_PORT, socket: proxySocket },
      services: services.map(({ sandboxPort }, index) => ({
        port: sandboxPort,
        socket: serviceSockets[index] ?? '',
      })),
    },
    ready: Promise.all(servers.map(listenSettled)).then(() => undefined),
    close: () => {
      if (closed) return;
      closed = true;
      for (const server of servers) server.close();
      for (const connection of open) for (const socket of connection) socket.destroy();
      for (const path of paths) rmSync(path, { force: true });
    },
  };
};
