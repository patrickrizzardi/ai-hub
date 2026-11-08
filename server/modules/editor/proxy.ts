import { createServer, request } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { readAllowedOrigins } from '../../transport/ws/options';
import { editors, isLaunchId, readEditorBase } from './editors';
import type { Route } from './editors';
import { editorCookie, editorSignIn, editorTokenOf } from './signIn';
import type { EditorCaller, EditorSignIn } from './signIn';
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
 * Signing in (signIn.ts has the whole flow): the browser never sends the hub's hub_session cookie
 * here, since it is host-only on the hub's own host and every editor has a host of its own. The
 * client loads an editor's url once with a one-time ticket the hub minted, `/<launchId>/?ticket=`;
 * a GET of exactly that path on the editor's own host redeems it, opens an editor session, sets it
 * as the hub_editor cookie on `Path=/<launchId>/` of that host and answers 302 to the same url
 * without the ticket (no-store, no referrer), so the ticket stays in no address bar, history entry
 * or Referer. A ticket that is unknown, used, expired, for another launch or of a hub session that
 * has ended is 401 and opens nothing; a good one on the wrong host is 404 and opens nothing either.
 *
 * Every other request and every upgrade, before anything reaches an editor:
 *  - the hub_editor cookie must hold an editor session for the launch id in the path whose hub
 *    session is live, else 401 (a ticket is never taken here, and the hub_session cookie counts for
 *    nothing); a session lookup that fails is 500;
 *  - the launch id must name a ready editor of that user, and the Host header (lowercased, its port
 *    included) must be exactly that editor's own host, else 404, with nothing said about whether it
 *    exists: a launch id asked for on another worktree's host, the base's bare host, any other name
 *    or no Host at all reaches nothing;
 *  - an upgrade that sends an Origin must send that editor's own origin or one of the hub client's
 *    (WS_ALLOWED_ORIGINS, as the hub's own websocket reads them), else 403; another worktree's
 *    editor is a foreign page. An upgrade with no Origin is no browser, and still has to be signed
 *    in (the hub's websocket has the same rule, transport/ws/options.ts). Every answer that tells
 *    these apart comes after the cookie check, which only the owner's browser passes, so a page
 *    that guesses at launch ids learns nothing: it gets 401 for each;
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
 * The one cookie this listener sets is its own hub_editor, on the ticket's redirect.
 *
 * A proxied websocket is one window of the editor: it holds the editor's lease from its upgrade to
 * its close (editors.ts windowOpened, which refuses past MAX_WINDOWS with 503), a stopped editor
 * closes its windows, and so does the end of the hub session it was signed in with
 * (signIn.ts windowOpened).
 *
 * Limits: the hub's rate limiter (YinzerFlow's, in Dragonfly) does not apply here, so the
 * workbench's burst of requests on load (about thirty) never counts against the hub's API. What
 * bounds this listener is the sign-in check before any work, MAX_WINDOWS per editor, and the
 * platform's header and request timeouts.
 */

export interface ProxyDeps {
  signIn: EditorSignIn;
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
  500: 'Internal Server Error',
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

  // The ready editor of the caller's this launch id names, on this request's Host, or null.
  const routeFor = (
    message: IncomingMessage,
    launchId: string,
    caller: EditorCaller,
  ): Route | null => {
    const found = deps.route(launchId, caller.userId);
    const host = message.headers.host?.toLowerCase();
    return found !== null && host === hostOf(found.origin) ? found : null;
  };

  // A sign-in step's answer, or undefined when it threw (a hub session that could not be read).
  const orFailed = async <T>(step: Promise<T>): Promise<T | undefined> =>
    step.catch((error: unknown) => {
      console.error('The editor proxy could not look the session up', error);
      return undefined;
    });

  // The editor this request reaches and who is calling, or the refusal already answered (null).
  const target = async (
    message: IncomingMessage,
    refuseWith: (status: number, error: string) => void,
    gone: () => boolean,
  ): Promise<(Route & { launchId: string; caller: EditorCaller }) | null> => {
    const launchId = launchIdOf(message.url);
    if (launchId === null) {
      refuseWith(404, 'Not found');
      return null;
    }
    const caller = await orFailed(
      deps.signIn.authenticate(editorTokenOf(message.headers.cookie), launchId),
    );
    // the browser went while the session was read: nothing is answered or taken for it
    if (gone()) return null;
    if (caller === undefined) {
      refuseWith(500, 'Something went wrong');
      return null;
    }
    if (caller === null) {
      refuseWith(401, 'Not signed in');
      return null;
    }
    const found = routeFor(message, launchId, caller);
    if (found === null) {
      refuseWith(404, 'Not found');
      return null;
    }
    return { ...found, launchId, caller };
  };

  // The ticket a GET of exactly /<launchId>/ carries, with the launch id and the url to send the
  // browser on to without it; null for any other request.
  const ticketOf = (
    message: IncomingMessage,
  ): { ticket: string; launchId: string; then: string } | null => {
    const launchId = launchIdOf(message.url);
    if (message.method !== 'GET' || launchId === null) return null;
    const url = new URL(message.url ?? '/', 'http://editor.invalid');
    const ticket = url.searchParams.get('ticket');
    if (ticket === null || url.pathname !== `/${launchId}/`) return null;
    url.searchParams.delete('ticket');
    return { ticket, launchId, then: `${url.pathname}${url.search}` };
  };

  // Trades a ticket for an editor session: its cookie and a redirect to the url without the
  // ticket, or the refusal.
  const redeem = async (
    message: IncomingMessage,
    response: ServerResponse,
    { ticket, launchId, then }: { ticket: string; launchId: string; then: string },
    gone: () => boolean,
  ): Promise<void> => {
    const caller = await orFailed(deps.signIn.redeem(ticket, launchId));
    if (gone()) return;
    if (caller === undefined) {
      refuse(response, 500, 'Something went wrong');
      return;
    }
    if (caller === null) {
      refuse(response, 401, 'Not signed in');
      return;
    }
    if (routeFor(message, launchId, caller) === null) {
      refuse(response, 404, 'Not found');
      return;
    }
    const token = deps.signIn.startSession(caller);
    // the hub session ended while it was read
    if (token === null) {
      refuse(response, 401, 'Not signed in');
      return;
    }
    response.writeHead(302, {
      location: then,
      'set-cookie': editorCookie(token, launchId),
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'content-security-policy': csp,
      'content-length': 0,
    });
    response.end();
  };

  // Every step below awaits a session read first; a browser that goes meanwhile (`gone`, set by the
  // connection's close, which is registered before any await) gets nothing answered and nothing
  // taken for it: no editor session, no connection to the editor, no window.
  const serve = async (incoming: IncomingMessage, response: ServerResponse): Promise<void> => {
    let closed = false;
    response.on('close', () => {
      closed = true;
    });
    const gone = (): boolean => closed;
    const ticket = ticketOf(incoming);
    if (ticket !== null) {
      incoming.resume();
      await redeem(incoming, response, ticket, gone);
      return;
    }
    const found = await target(
      incoming,
      (status, error) => {
        refuse(response, status, error);
      },
      gone,
    );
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
  };

  const upgrade = async (
    incoming: IncomingMessage,
    client: Duplex,
    head: Buffer,
  ): Promise<void> => {
    client.on('error', () => undefined);
    // a browser that goes before the upgrade is answered: Bun's socket says so with 'end' (it
    // emits no 'close' while the upgrade is pending), Node's with 'close'
    const browser = { gone: false };
    const markGone = (): void => {
      browser.gone = true;
    };
    client.once('end', markGone);
    client.once('close', markGone);
    const found = await target(
      incoming,
      (status, error) => {
        refuseUpgrade(client, status, error);
      },
      () => browser.gone,
    );
    if (found === null) {
      // a browser that went is let go of; Bun leaves its side half open otherwise
      if (browser.gone) client.destroy();
      return;
    }
    const origin = incoming.headers.origin?.toLowerCase();
    if (origin !== undefined && origin !== found.origin && !clientOrigins.has(origin)) {
      refuseUpgrade(client, 403, 'This origin may not open the editor');
      return;
    }
    const editorDone = deps.windowOpened(found.launchId, () => client.destroy());
    if (editorDone === null) {
      refuseUpgrade(client, 503, 'The editor is not ready, or has too many windows open');
      return;
    }
    const signInDone = deps.signIn.windowOpened(found.caller, () => client.destroy());
    // the hub session ended while it was read
    if (signInDone === null) {
      editorDone();
      refuseUpgrade(client, 401, 'Not signed in');
      return;
    }
    const done = (): void => {
      editorDone();
      signInDone();
    };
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
  };

  // target and redeem answer a failed session lookup themselves; anything else that throws ends the connection
  // rather than leaving it hanging.
  const server = createServer((incoming, response) => {
    serve(incoming, response).catch((error: unknown) => {
      console.error('The editor proxy failed a request', error);
      response.destroy();
    });
  });
  server.on('upgrade', (incoming: IncomingMessage, client: Duplex, head: Buffer) => {
    upgrade(incoming, client, head).catch((error: unknown) => {
      console.error('The editor proxy failed an upgrade', error);
      client.destroy();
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
 * address inside the container, which compose publishes on the host's loopback only, with the
 * sign-in's sweep of ended hub sessions every SWEEP_MS until it closes.
 */
export const startEditorProxy = async (
  port = Number(Bun.env['EDITOR_PORT'] ?? 3300),
): Promise<EditorProxy> => {
  const base = readEditorBase();
  if (typeof base === 'string') console.warn(base);
  const registry = editors();
  const signIn = editorSignIn();
  const server = createEditorProxy({
    signIn,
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
  const stopSweeping = signIn.startSweeping();
  const address = server.address();
  return {
    port: typeof address === 'object' && address !== null ? address.port : port,
    close: async () =>
      new Promise((resolve) => {
        stopSweeping();
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      }),
  };
};
