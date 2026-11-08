import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { createConnection, createServer as createRawServer } from 'node:net';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serveStandIn } from '../../test/editorStandIn';
import { fakeClock } from '../../test/fakeClock';
import { createEditorProxy } from './proxy';
import { createEditorSignIn, HUB_SESSION_CACHE_MS } from './signIn';

/*
 * Who the editor proxy (proxy.ts) lets through, over real HTTP and real upgrades, to stand-in
 * editors on real unix sockets (the editor itself is a third-party process). The sign-in is the real
 * one (signIn.ts) with a fake clock, each editor's cookie got through its ticket in beforeAll, and
 * hub sessions a table here (their lookup against the database is server/test/editor-signin.test.ts);
 * which editors exist, and on which worktree's origin, is a table. High tier
 * (sign-in, and the boundary between one project's editor and another's in the owner's browser).
 * Bugs caught: an unsigned request or upgrade reaching an editor; a cookie of one launch reaching
 * another launch, the caller's or not; a launch id answered on a host other than its own worktree's
 * (another worktree's, the bare base, a made-up or zero-padded label, another port, none), which
 * would put two projects' editors on one origin again; a host matched with its case kept; a foreign
 * page or another worktree's editor opening an editor's websocket; the hub's Cookie or Authorization
 * reaching the project's code; a Set-Cookie from the editor reaching the browser, on a response or
 * on an upgrade's answer; the frame-ancestors policy missing. Each table is one contract, its rows
 * the edge cases of the Host and Origin rules; the two tests after them are the two accepted
 * upgrades plus the one accepted request, each checking what crosses.
 */

const OURS = 'a'.repeat(32);
const THEIRS = 'b'.repeat(32);
const UNKNOWN = 'c'.repeat(32);
const OURS_TOO = 'd'.repeat(32);
// an editor that answers every upgrade with an interim 100 head and then a 101 head with a cookie
const INTERIM = 'e'.repeat(32);
const OWNER = 1;
const OTHER = 2;
// each user's hub session id is their user id; a lookup of OWNER's fails while lookupFails is set
let lookupFails = false;
const clock = fakeClock();
const signIn = createEditorSignIn({
  clock,
  liveSession: async (id) => {
    if (lookupFails) throw new Error('the session lookup failed');
    return Promise.resolve({
      id,
      userId: id,
      createdAt: new Date(0),
      expiresAt: new Date(8.64e15),
    });
  },
});
// the hub_editor cookie of each editor, as its owner's browser holds it after the ticket
const cookies: Record<string, string> = {};
const CLIENT = 'http://hub.test';
// the owner's editors on worktrees 1 and 2, the other user's on worktree 3, under the base
// http://editor.test:3300
const HOST = 'w1.editor.test:3300';
const ORIGIN = `http://${HOST}`;
const SECOND_HOST = 'w2.editor.test:3300';
const THEIR_HOST = 'w3.editor.test:3300';

let dir = '';
// one stand-in per editor, each answering only under its own base path, so a request routed to the
// wrong one would be answered 404 by it rather than 200 or 101
let standIns: Array<ReturnType<typeof Bun.serve>> = [];
const interim = createRawServer((socket) => {
  socket.on('error', () => undefined);
  socket.once('data', () => {
    socket.write(
      'HTTP/1.1 100 Continue\r\n\r\n' +
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        'Set-Cookie: editor=1; Domain=editor.test\r\n\r\n',
    );
  });
});
let proxy: Server;
let address = '';
let windows = 0;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'editor-proxy-'));
  const editors: Record<string, { userId: number; socket: string; origin: string }> = {
    [OURS]: { userId: OWNER, socket: join(dir, 'ours.sock'), origin: ORIGIN },
    [OURS_TOO]: {
      userId: OWNER,
      socket: join(dir, 'ours-too.sock'),
      origin: `http://${SECOND_HOST}`,
    },
    [THEIRS]: { userId: OTHER, socket: join(dir, 'theirs.sock'), origin: `http://${THEIR_HOST}` },
  };
  standIns = Object.entries(editors).map(([id, editor]) => serveStandIn(editor.socket, `/${id}`));
  editors[INTERIM] = { userId: OWNER, socket: join(dir, 'interim.sock'), origin: ORIGIN };
  await new Promise<void>((ready) => interim.listen(join(dir, 'interim.sock'), ready));
  proxy = createEditorProxy({
    signIn,
    route: (launchId, userId) => {
      const editor = editors[launchId];
      return editor?.userId === userId ? { socket: editor.socket, origin: editor.origin } : null;
    },
    windowOpened: () => {
      windows += 1;
      return () => {
        windows -= 1;
      };
    },
    clientOrigins: [CLIENT],
  });
  await new Promise<void>((ready) => proxy.listen(0, '127.0.0.1', ready));
  const bound = proxy.address();
  address = `127.0.0.1:${typeof bound === 'object' && bound !== null ? bound.port : 0}`;
  for (const [launchId, editor] of Object.entries(editors)) {
    const ticket = signIn.mint({ userId: editor.userId, launchId, hubSessionId: editor.userId });
    const traded = await fetch(`http://${address}/${launchId}/?ticket=${ticket}`, {
      headers: { host: new URL(editor.origin).host },
      redirect: 'manual',
    });
    cookies[launchId] = (traded.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  }
});

afterAll(async () => {
  proxy.closeAllConnections();
  await new Promise((closed) => proxy.close(closed));
  await Promise.all(standIns.map(async (standIn) => standIn.stop(true)));
  await new Promise((closed) => interim.close(closed));
  rmSync(dir, { recursive: true, force: true });
});

// The cookie header of the editor `launchId`'s owner, none for null.
const signedIn = (launchId: string | null): Record<string, string> =>
  launchId === null ? {} : { cookie: cookies[launchId] ?? '' };

// A raw request for `path` with exactly these headers, as an upgrade when `upgrade` is set; the
// answer's first head, status line and headers, as text, or whatever arrived before the proxy ended
// the connection without one ('' for nothing). With no Host it is HTTP/1.0, which may leave Host
// out: the platform answers an HTTP/1.1 request without one 400 before the proxy sees it.
const answerHead = async (
  path: string,
  headers: Record<string, string>,
  upgrade = false,
): Promise<string> => {
  const [host, port] = address.split(':');
  const lines = [
    `GET ${path} HTTP/1.${'host' in headers ? 1 : 0}`,
    ...(upgrade
      ? [
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64')}`,
          'Sec-WebSocket-Version: 13',
        ]
      : ['Connection: close']),
    ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
  ];
  return new Promise((resolve, reject) => {
    let received = '';
    const socket = createConnection({ host, port: Number(port) }, () => {
      socket.write(`${lines.join('\r\n')}\r\n\r\n`);
    });
    socket.setEncoding('latin1');
    socket.on('close', () => {
      resolve(received);
    });
    socket.on('data', (chunk: string) => {
      received += chunk;
      const end = received.indexOf('\r\n\r\n');
      if (end < 0) return;
      socket.destroy();
      resolve(received.slice(0, end));
    });
    socket.on('error', reject);
  });
};

const statusOf = (head: string): number => Number(head.split(' ')[1]);

// The headers the stand-in editor received on an upgrade that went through.
const upgradeHeaders = async (headers: Record<string, string>): Promise<Record<string, string>> => {
  const Client = WebSocket as unknown as new (
    url: string,
    options: { headers: Record<string, string> },
  ) => WebSocket;
  const ws = new Client(`ws://${address}/${OURS}/`, { headers });
  const first = await new Promise<string>((resolve, reject) => {
    ws.addEventListener('message', (event) => {
      resolve(String(event.data));
    });
    ws.addEventListener('error', () => {
      reject(new Error('refused'));
    });
  });
  ws.close();
  return (JSON.parse(first) as { upgrade: Record<string, string> }).upgrade;
};

describe('HTTP', () => {
  test.each<[string, string, string | null, string | null, number]>([
    ['not signed in', OURS, null, HOST, 401],
    ["a launch id nobody has, with another launch's cookie", UNKNOWN, OURS, HOST, 401],
    ["another user's editor, with the caller's cookie", THEIRS, OURS, THEIR_HOST, 401],
    ["the caller's other editor, with this one's cookie", OURS_TOO, OURS, SECOND_HOST, 401],
    ["the editor on another worktree's host", OURS, OURS, SECOND_HOST, 404],
    ['the editor on the bare base host', OURS, OURS, 'editor.test:3300', 404],
    ['the editor on an unknown label', OURS, OURS, 'x1.editor.test:3300', 404],
    ['the editor on its label with a leading zero', OURS, OURS, 'w01.editor.test:3300', 404],
    ['the editor on its host with another port', OURS, OURS, 'w1.editor.test:3301', 404],
    ['the editor with no Host', OURS, OURS, null, 404],
    ['the editor on its own host in capitals', OURS, OURS, HOST.toUpperCase(), 200],
  ])('%s', async (_, launchId, cookieOf, host, status) => {
    const head = await answerHead(`/${launchId}/`, {
      ...signedIn(cookieOf),
      ...(host === null ? {} : { host }),
    });
    expect(statusOf(head)).toBe(status);
  });

  // High tier (sign-in). Bug caught: a failed session lookup answered as signed in or as a
  // hanging request, or one that takes the listener down so the next request goes unanswered.
  test('a session lookup that fails is 500, and the next request is still served', async () => {
    // past the cached read, so the next request looks the hub session up
    clock.advance(HUB_SESSION_CACHE_MS);
    lookupFails = true;
    const failed = await answerHead(`/${OURS}/`, { ...signedIn(OURS), host: HOST });
    lookupFails = false;
    expect(statusOf(failed)).toBe(500);
    expect(statusOf(await answerHead(`/${OURS}/`, { ...signedIn(OURS), host: HOST }))).toBe(200);
  });

  test("the owner's request arrives without the hub's sign-in, and only the hub may frame it", async () => {
    const response = await fetch(`http://${address}/${OURS}/page`, {
      headers: {
        host: HOST,
        cookie: `${cookies[OURS]}; hub_session=secret`,
        authorization: 'Bearer hub',
      },
    });
    expect(response.status).toBe(200);
    const seen = (await response.json()) as { path: string; headers: Record<string, string> };
    expect(seen.path).toBe(`/${OURS}/page`);
    expect(seen.headers['cookie']).toBeUndefined();
    expect(seen.headers['authorization']).toBeUndefined();
    expect(response.headers.get('content-security-policy')).toContain(
      `frame-ancestors ${CLIENT} 'self'`,
    );
    expect(response.headers.get('set-cookie')).toBeNull();
  });
});

describe('websocket upgrade', () => {
  test.each<[string, string, string | null, string, string, number]>([
    ['not signed in', OURS, null, HOST, ORIGIN, 401],
    ["to a launch id nobody has, with another launch's cookie", UNKNOWN, OURS, HOST, ORIGIN, 401],
    ["to another user's editor", THEIRS, OURS, THEIR_HOST, `http://${THEIR_HOST}`, 401],
    ["on another worktree's host", OURS, OURS, SECOND_HOST, `http://${SECOND_HOST}`, 404],
    ['from a foreign page', OURS, OURS, HOST, 'http://evil.test', 403],
    ["from another worktree's editor", OURS, OURS, HOST, `http://${SECOND_HOST}`, 403],
    ['from the bare base', OURS, OURS, HOST, 'http://editor.test:3300', 403],
  ])('%s is refused', async (_, launchId, cookieOf, host, origin, status) => {
    const head = await answerHead(`/${launchId}/`, { ...signedIn(cookieOf), host, origin }, true);
    expect(statusOf(head)).toBe(status);
    expect(windows).toBe(0);
  });

  test.each([
    ['its own page', ORIGIN],
    ["the hub client's", CLIENT],
  ])("an upgrade from %s arrives without the hub's sign-in", async (_, origin) => {
    const seen = await upgradeHeaders({
      host: HOST,
      origin,
      cookie: `${cookies[OURS]}; hub_session=secret`,
      authorization: 'Bearer hub',
    });
    expect(seen['origin']).toBe(origin);
    expect(seen['cookie']).toBeUndefined();
    expect(seen['authorization']).toBeUndefined();
  });

  test("the editor's answer to an upgrade reaches the browser without its Set-Cookie", async () => {
    const head = await answerHead(
      `/${OURS}/`,
      { ...signedIn(OURS), host: HOST, origin: ORIGIN },
      true,
    );
    expect(statusOf(head)).toBe(101);
    expect(head.toLowerCase()).toContain('upgrade: websocket');
    expect(head.toLowerCase()).not.toContain('set-cookie');
  });

  // High tier. Bug caught: only the first head of an upgrade's answer filtered, so a 101 with a
  // Set-Cookie sent after an interim 100 reaches the browser unfiltered.
  test("an upgrade answered with an interim 100 first ends with nothing of the editor's sent on", async () => {
    const received = await answerHead(
      `/${INTERIM}/`,
      { ...signedIn(INTERIM), host: HOST, origin: ORIGIN },
      true,
    );
    expect(received).toBe('');
  });
});
