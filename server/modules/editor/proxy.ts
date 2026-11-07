import { createServer, request } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { resolveUser as hubResolveUser } from '../../transport/hooks/auth';
import type { RequestHeaders } from '../../transport/hooks/auth';
import { readAllowedOrigins } from '../../transport/ws/options';
import { editors, isLaunchId, readEditorBase } from './editors';
import type { Route } from './editors';
import { tryConnectPinned } from './socket';

/*
 * The editor proxy: a listener of its own in the hub's process (EDITOR_PORT, published on loopback
 * in compose.yml) that pipes HTTP requests and websocket upgrades, byte for byte, to the editor
 * (editors.ts) whose launch id starts the path: /<launchId>/..., the editor server's own base path.
 *
 * Why a listener of its own, not a route of the hub's: YinzerFlow cannot proxy the editor. It sends
 * a Buffer body base64-encoded (fonts, images and extension downloads would arrive corrupt), buffers
 * every response whole, and would make the hub terminate and re-open every websocket (measured:
 * .claude/spikes/editor-seam-findings.md, section 3). And why its own origin: the editor serves the
 * project's files as they are (an .html file comes back as text/html with its scripts), and web
 * extensions run on the page's origin, so on the hub's origin any project file or extension would
 * run as the hub's page and call the hub's API as the owner. And each worktree's editor on an origin
 * of its own (editors.ts): on one origin shared by every editor, a project's page or extension could
 * read and write another project's editor's browser storage and script its pages. The browser
 * reaches each at its worktree's host under EDITOR_PUBLIC_ORIGIN, never the hub's address.
 *
 * Every request and every upgrade, before anything reaches an editor:
 *  - the caller is the hub's signed-in user, through the same resolveUser every hub route calls
 *    (transport/hooks/auth.ts); none is 401, as requireUser answers;
 *  - the launch id must name a ready editor of that user, and the Host header (lowercased, its port
 *    included) must be exactly that editor's own host, else 404, with nothing said about whether it
 *    exists: a launch id asked for on another worktree's host, the base's bare host, any other name
 *    or no Host at all reaches nothing;
 *  - an upgrade that sends an Origin must send that editor's own origin or one of the hub client's
 *    (WS_ALLOWED_ORIGINS, as the hub's own websocket reads them), else 403; another worktree's
 *    editor is a foreign page. An upgrade with no Origin is no browser, carries no one's cookies,
 *    and still has to be signed in (the hub's websocket has the same rule, transport/ws/options.ts);
 *  - the Cookie and Authorization headers are dropped: nothing of the hub's sign-in reaches the
 *    editor, which runs the project's code;
 *  - the connection to the editor is the pinned one (socket.ts), which a symlink in the editor's
 *    socket folder cannot redirect.
 * Every response gets `Content-Security-Policy: frame-ancestors` naming the hub client's origins
 * and 'self' (the editor's own origin, which the workbench's extension host frame is framed by),
 * so only the hub's page and the editor's own pages can frame the editor. It goes on every
 * response, not only text/html: an SVG or XML file is a document a frame can load too. The
 * editor's own Content-Security-Policy is kept beside it (a browser enforces both). Every
 * Set-Cookie from the editor is dropped, on a response and on an upgrade's answer alike: nothing in
 * the editor needs a cookie, and every editor's host sits under the same base, where a cookie set
 * with a Domain reaches the other worktrees' editors, which the browser counts as the same site.
 *
 * A proxied websocket is one window of the editor: it holds the editor's lease from its upgrade to
 * its close (editors.ts windowOpened, which refuses past MAX_WINDOWS with 503), and a stopped editor
 * closes its windows.
 *
 * Limits: the hub's rate limiter (YinzerFlow's, in Dragonfly) does not apply here, so the
 * workbench's burst of requests on load (about thirty) never counts against the hub's API. What
 * bounds this listener is the sign-in check before any work, MAX_WINDOWS per editor, and the
 * platform's header and request timeouts.
 */

export interface ProxyDeps {
  resolveUser: (headers: RequestHeaders) => number | null;
  // the socket and origin of the ready editor this launch id names, when it is the user's
  route: (launchId: string, userId: number) => Route | null;
  windowOpened: (launchId: string, close: () => void) => (() => void) | null;
  // the hub client's origins, lowercased: who may frame the editor, and open its websockets
  clientOrigins: ReadonlyArray<string>;
}

// request headers that never go to the editor: the hub's sign-in, and hop-by-hop headers the
// platform sets per connection
const DROPPED_REQUEST = new Set([
  'cookie',
  'authorization',
  'proxy-authorization',
  'connection',
  'keep-alive',
  'proxy-connection',
  'transfer-encoding',
  'te',
  'trailer',
  'upgrade',
]);

// an upgrade keeps its Connection and Upgrade headers, which make it one
const DROPPED_UPGRADE = new Set(['cookie', 'authorization', 'proxy-authorization']);

const DROPPED_RESPONSE = new Set([
  'set-cookie',
  'connection',
  'keep-alive',
  'proxy-connection',
  'transfer-encoding',
  'trailer',
]);

// The request's headers as resolveUser reads them: lowercased names, one value each.
const headersOf = (message: IncomingMessage): RequestHeaders => {
  const headers: RequestHeaders = {};
  for (const [name, value] of Object.entries(message.headers)) {
    headers[name] = Array.isArray(value) ? value.join(', ') : value;
  }
  return headers;
};

// The host part of an origin, port included when it is not the scheme's default, as a browser
// sends it in Host.
const hostOf = (origin: string): string => new URL(origin).host;

// The launch id the path starts with, or null.
const launchIdOf = (url: string | undefined): string | null => {
  const first = (url ?? '').split(/[/?#]/)[1] ?? '';
  return isLaunchId(first) ? first : null;
};

// Raw header pairs, as sent, without the dropped names.
const keptPairs = (
  raw: ReadonlyArray<string>,
  dropped: ReadonlySet<string>,
): Array<[string, string]> => {
  const pairs: Array<[string, string]> = [];
  for (let at = 0; at + 1 < raw.length; at += 2) {
    const name = raw[at] ?? '';
    if (!dropped.has(name.toLowerCase())) pairs.push([name, raw[at + 1] ?? '']);
  }
  return pairs;
};

const grouped = (pairs: ReadonlyArray<[string, string]>): Record<string, Array<string>> => {
  const headers: Record<string, Array<string>> = {};
  for (const [name, value] of pairs) {
    const key = name.toLowerCase();
    (headers[key] ??= []).push(value);
  }
  return headers;
};

// 'self' is there because the workbench frames its own pages (the web extension host's frame,
// webWorkerExtensionHostIframe.html); a policy naming only the hub's origins blocks that frame,
// since every ancestor up the chain must be allowed, the workbench's own origin included.
const frameAncestors = (origins: ReadonlyArray<string>): string =>
  `frame-ancestors ${[...origins, "'self'"].join(' ')}`;

const refuse = (response: ServerResponse, status: number, error: string): void => {
  const body = JSON.stringify({ error });
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
  });
  response.end(body);
};

const STATUS_TEXT: Record<number, string> = {
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
};

// An upgrade refused before any byte reached an editor: a plain HTTP answer, then the connection
// ends.
const refuseUpgrade = (client: Duplex, status: number, error: string): void => {
  const body = JSON.stringify({ error });
  client.end(
    `HTTP/1.1 ${status} ${STATUS_TEXT[status] ?? ''}\r\nContent-Type: application/json\r\n` +
      `Content-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
  );
};

// the most an upgrade's answer head may hold before the proxy gives up on it
const MAX_ANSWER_HEAD = 64 * 1024;

/*
 * Reads the first head of the editor's answer to an upgrade (its status line and headers). When its
 * status is 101 or a final one (2xx to 5xx), relays that head to the browser without its Set-Cookie
 * lines and without any header folded onto the next line (obs-fold, so no Set-Cookie can ride on
 * one), then calls `then` to pipe everything after it both ways unread. Only that first head is
 * filtered, so any other first head ends both sides with nothing written to the browser: an
 * interim 1xx other than 101 (a websocket upgrade never gets one, and a second head after it would
 * reach the browser unfiltered), or a status line that is not `HTTP/1.x` and three digits. So does a
 * head that does not end within MAX_ANSWER_HEAD; a connection that closes first ends both sides
 * through the caller's close handlers.
 */
const relayAnswerHead = (upstream: Duplex, client: Duplex, then: () => void): void => {
  let held = Buffer.alloc(0);
  const endBoth = (): void => {
    upstream.destroy();
    client.destroy();
  };
  const onData = (chunk: Buffer): void => {
    held = Buffer.concat([held, chunk]);
    const end = held.indexOf('\r\n\r\n');
    if (end < 0) {
      if (held.length > MAX_ANSWER_HEAD) endBoth();
      return;
    }
    upstream.pause();
    upstream.off('data', onData);
    const lines = held.subarray(0, end).toString('latin1').split('\r\n');
    const status = Number(/^HTTP\/1\.[01] (\d{3})(?: |$)/.exec(lines[0] ?? '')?.[1] ?? 0);
    if (status !== 101 && (status < 200 || status > 599)) {
      endBoth();
      return;
    }
    const kept = lines.filter(
      (line, at) => at === 0 || (!/^[ \t]/.test(line) && !/^set-cookie\s*:/i.test(line)),
    );
    client.write(Buffer.from(`${kept.join('\r\n')}\r\n\r\n`, 'latin1'));
    const rest = held.subarray(end + 4);
    if (rest.length > 0) client.write(rest);
    then();
  };
  upstream.on('data', onData);
};

export const createEditorProxy = (deps: ProxyDeps): Server => {
  const csp = frameAncestors(deps.clientOrigins);
  const clientOrigins = new Set(deps.clientOrigins);

  // The editor this request reaches, or the refusal already answered (null).
  const target = (
    message: IncomingMessage,
    refuseWith: (status: number, error: string) => void,
  ): (Route & { launchId: string }) | null => {
    const userId = deps.resolveUser(headersOf(message));
    if (userId === null) {
      refuseWith(401, 'Not signed in');
      return null;
    }
    const launchId = launchIdOf(message.url);
    const found = launchId === null ? null : deps.route(launchId, userId);
    const host = message.headers.host?.toLowerCase();
    if (launchId === null || found === null || host !== hostOf(found.origin)) {
      refuseWith(404, 'Not found');
      return null;
    }
    return { ...found, launchId };
  };

  const server = createServer((incoming, response) => {
    const found = target(incoming, (status, error) => {
      refuse(response, status, error);
    });
    if (found === null) {
      incoming.resume();
      return;
    }
    const pinned = tryConnectPinned(found.socket);
    if (pinned === null) {
      refuse(response, 502, 'The editor did not answer');
      incoming.resume();
      return;
    }
    const upstream = request(
      {
        createConnection: () => pinned,
        method: incoming.method,
        path: incoming.url,
        headers: grouped(keptPairs(incoming.rawHeaders, DROPPED_REQUEST)),
      },
      (answer) => {
        const headers = grouped(keptPairs(answer.rawHeaders, DROPPED_RESPONSE));
        headers['content-security-policy'] = [...(headers['content-security-policy'] ?? []), csp];
        response.writeHead(answer.statusCode ?? 502, headers);
        answer.pipe(response);
      },
    );
    upstream.on('error', () => {
      if (response.headersSent) response.destroy();
      else refuse(response, 502, 'The editor did not answer');
    });
    response.on('close', () => {
      upstream.destroy();
      pinned.destroy();
    });
    incoming.pipe(upstream);
  });

  server.on('upgrade', (incoming: IncomingMessage, client: Duplex, head: Buffer) => {
    client.on('error', () => undefined);
    const found = target(incoming, (status, error) => {
      refuseUpgrade(client, status, error);
    });
    if (found === null) return;
    const origin = incoming.headers.origin?.toLowerCase();
    if (origin !== undefined && origin !== found.origin && !clientOrigins.has(origin)) {
      refuseUpgrade(client, 403, 'This origin may not open the editor');
      return;
    }
    const done = deps.windowOpened(found.launchId, () => client.destroy());
    if (done === null) {
      refuseUpgrade(client, 503, 'The editor is not ready, or has too many windows open');
      return;
    }
    const upstream = tryConnectPinned(found.socket);
    if (upstream === null) {
      done();
      refuseUpgrade(client, 502, 'The editor did not answer');
      return;
    }
    upstream.on('error', () => client.destroy());
    client.on('close', () => {
      done();
      upstream.destroy();
    });
    upstream.on('close', () => client.destroy());
    upstream.once('connect', () => {
      const lines = keptPairs(incoming.rawHeaders, DROPPED_UPGRADE).map(
        ([name, value]) => `${name}: ${value}\r\n`,
      );
      upstream.write(`${incoming.method} ${incoming.url} HTTP/1.1\r\n${lines.join('')}\r\n`);
      if (head.length > 0) upstream.write(head);
      relayAnswerHead(upstream, client, () => {
        upstream.pipe(client);
        client.pipe(upstream);
      });
    });
  });

  return server;
};

export interface EditorProxy {
  port: number;
  close: () => Promise<void>;
}

/*
 * Starts the hub's editor proxy on EDITOR_PORT (default 3300; 0 picks a free port), on every
 * address inside the container, which compose publishes on the host's loopback only.
 */
export const startEditorProxy = async (
  port = Number(Bun.env['EDITOR_PORT'] ?? 3300),
): Promise<EditorProxy> => {
  const base = readEditorBase();
  if (typeof base === 'string') console.warn(base);
  const registry = editors();
  const server = createEditorProxy({
    resolveUser: hubResolveUser,
    route: registry.route,
    windowOpened: registry.windowOpened,
    clientOrigins: readAllowedOrigins(),
  });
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
