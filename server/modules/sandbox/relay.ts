import { spawn } from 'node:child_process';
import { closeSync, rmSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import type { Socket } from 'node:net';
import { constants } from 'node:os';

/*
 * The in-sandbox half of an agent's network (sandbox/egress.ts is the hub's half), and the first
 * process an egress sandbox starts (sandbox/bwrap.ts). It is run, never imported, and only this
 * file is bound into the sandbox, so it imports nothing but Node's built-ins.
 *
 *   bun relay.ts <cwd> [--reach=<socket>] <proxyPort>=<socket> [<port>=<socket> ...] -- <command> [args ...]
 *
 * It listens on 127.0.0.1:<port> for each pair, the first being the HTTP proxy, and pipes every
 * connection to the pair's unix socket. Once all listen, it starts the command in cwd with the
 * environment it was given plus HTTPS_PROXY, HTTP_PROXY and ALL_PROXY naming the proxy port and
 * NO_PROXY naming the loopback (upper and lower case each), set last so nothing in the given
 * environment overrides them. Descriptor 3 (the CLI's OAuth token, claude/confine.ts) is handed to
 * the command and then closed here, so the token sits in no process but the command. SIGTERM,
 * SIGINT and SIGHUP are passed on, and it exits with the command's code (128 plus the signal's
 * number when a signal ended it).
 *
 * With --reach=<socket> it also listens on that unix socket, the other way round: the hub (the
 * browser driver, browserDriver/) connects to it from outside, sends one line holding a port, and
 * this process connects to 127.0.0.1:<port> inside the sandbox and answers "ok" or "refused" on one
 * line, after which the two are piped together. That is how the hub reaches an app the agent
 * booted on the sandbox's own loopback. It only ever dials the sandbox's own loopback, so it gives
 * the sandbox nothing it does not already have; without the flag nothing listens.
 *
 * A socket that is not there yet (ENOENT) or not listening yet (ECONNREFUSED) is retried for
 * RETRY_FOR_MS, so the order in which the hub listens and this starts never matters. The relay
 * holds no privilege and no policy: whatever it does, the agent reaches only the hub's sockets.
 */

const REACH_FLAG = '--reach=';
const RETRY_EVERY_MS = 10;
const RETRY_FOR_MS = 2000;
const TOKEN_FD = 3;
const LOOPBACK = 'localhost,127.0.0.1,::1';
const REACH_LINE_MAX_BYTES = 8;
const REACH_LINE_TIMEOUT_MS = 5000;

interface Listener {
  port: number;
  socket: string;
}

const parseArgs = (
  argv: ReadonlyArray<string>,
): {
  cwd: string;
  reach: string | null;
  listeners: Array<Listener>;
  command: string;
  args: Array<string>;
} => {
  const split = argv.indexOf('--');
  const [cwd = '', ...given] = split < 0 ? [] : argv.slice(0, split);
  const reach =
    given.find((argument) => argument.startsWith(REACH_FLAG))?.slice(REACH_FLAG.length) ?? null;
  const pairs = given.filter((argument) => !argument.startsWith(REACH_FLAG));
  const [command = '', ...args] = split < 0 ? [] : argv.slice(split + 1);
  const listeners = pairs.map((pair) => {
    const at = pair.indexOf('=');
    return { port: Number(pair.slice(0, at)), socket: pair.slice(at + 1) };
  });
  if (
    cwd === '' ||
    command === '' ||
    listeners.length === 0 ||
    reach === '' ||
    listeners.some(({ port, socket }) => !Number.isInteger(port) || socket === '')
  ) {
    throw new Error(
      'usage: relay.ts <cwd> [--reach=<socket>] <proxyPort>=<socket> [<port>=<socket> ...] -- <command> [args ...]',
    );
  }
  return { cwd, reach, listeners, command, args };
};

// Connects to the unix socket, retrying while it is missing or not yet listening.
const connectRetrying = (
  socket: string,
  onReady: (out: Socket) => void,
  onFail: () => void,
): void => {
  const started = Date.now();
  const attempt = (): void => {
    const out = createConnection({ path: socket });
    out.once('connect', () => {
      onReady(out);
    });
    out.once('error', (error: NodeJS.ErrnoException) => {
      out.destroy();
      const early = error.code === 'ENOENT' || error.code === 'ECONNREFUSED';
      if (early && Date.now() - started < RETRY_FOR_MS) setTimeout(attempt, RETRY_EVERY_MS);
      else onFail();
    });
  };
  attempt();
};

const relay = async ({ port, socket }: Listener): Promise<void> =>
  new Promise((ready, failed) => {
    const server = createServer((client) => {
      client.pause();
      client.on('error', () => undefined);
      connectRetrying(
        socket,
        (out) => {
          out.on('error', () => client.destroy());
          out.on('close', () => client.destroy());
          client.on('close', () => out.destroy());
          client.pipe(out).pipe(client);
          client.resume();
        },
        () => {
          client.destroy();
        },
      );
    });
    server.once('error', failed);
    server.listen({ host: '127.0.0.1', port }, ready);
  });

// Serves the hub's connections to the sandbox's own loopback ports on a unix socket.
const serveReach = async (socket: string): Promise<void> =>
  new Promise((ready, failed) => {
    rmSync(socket, { force: true });
    const server = createServer((hub) => {
      hub.on('error', () => undefined);
      let line = '';
      const timer = setTimeout(() => hub.destroy(), REACH_LINE_TIMEOUT_MS);
      const onData = (chunk: Buffer): void => {
        line += chunk.toString('latin1');
        const end = line.indexOf('\n');
        if (end < 0 && line.length <= REACH_LINE_MAX_BYTES) return;
        hub.off('data', onData);
        hub.pause();
        clearTimeout(timer);
        const port = Number(line.slice(0, end));
        const rest = Buffer.from(line.slice(end + 1), 'latin1');
        if (end < 0 || !Number.isInteger(port) || port < 1 || port > 65535) {
          hub.end('refused\n');
          return;
        }
        const app = createConnection({ host: '127.0.0.1', port });
        app.once('error', () => {
          hub.end('refused\n');
        });
        app.once('connect', () => {
          app.on('error', () => hub.destroy());
          hub.on('close', () => app.destroy());
          app.on('close', () => hub.destroy());
          hub.write('ok\n');
          if (rest.length > 0) app.write(rest);
          hub.pipe(app).pipe(hub);
          hub.resume();
        });
      };
      hub.on('data', onData);
      hub.on('close', () => clearTimeout(timer));
    });
    server.once('error', failed);
    server.listen({ path: socket }, ready);
  });

const run = async (): Promise<void> => {
  const { cwd, reach, listeners, command, args } = parseArgs(process.argv.slice(2));
  await Promise.all([...listeners.map(relay), ...(reach === null ? [] : [serveReach(reach)])]);
  const proxy = `http://127.0.0.1:${listeners[0]?.port ?? 0}`;
  const child = spawn(command, args, {
    cwd,
    stdio: ['inherit', 'inherit', 'inherit', TOKEN_FD],
    env: {
      ...process.env,
      HTTPS_PROXY: proxy,
      https_proxy: proxy,
      HTTP_PROXY: proxy,
      http_proxy: proxy,
      ALL_PROXY: proxy,
      all_proxy: proxy,
      NO_PROXY: LOOPBACK,
      no_proxy: LOOPBACK,
    },
  });
  // the command holds its own copy of the token's descriptor; this process keeps none
  closeSync(TOKEN_FD);
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
    process.on(signal, () => child.kill(signal));
  }
  child.once('error', (error) => {
    console.error(`The sandbox relay could not start ${command}: ${error.message}`);
    process.exit(127);
  });
  child.once('exit', (code, signal) => {
    process.exit(code ?? 128 + (signal === null ? 0 : constants.signals[signal]));
  });
};

if (import.meta.main) {
  run().catch((error: unknown) => {
    console.error(
      `The sandbox relay failed: ${error instanceof Error ? error.message : 'unknown'}`,
    );
    process.exit(1);
  });
}
