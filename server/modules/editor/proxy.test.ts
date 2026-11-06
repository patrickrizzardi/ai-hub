import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serveStandIn } from '../../test/editorStandIn';
import { createEditorProxy } from './proxy';

/*
 * Who the editor proxy (proxy.ts) lets through, over real HTTP and real upgrades, to a stand-in
 * editor on a real unix socket (the editor itself is a third-party process). The sign-in check is
 * the proxy's own call to resolveUser, given here as one that reads `x-test-user`, as the test
 * harness's does; which editors exist is a table. High tier (sign-in and the hub's origin
 * boundary). Bugs caught, one per case: an unsigned request or upgrade reaching an editor; the
 * hub's Cookie or Authorization reaching the project's code; a foreign page opening an editor's
 * websocket; a launch id that is not the caller's ready editor reaching one; the frame-ancestors
 * policy missing. Nine cases, past the usual eight: the four refusals the proxy owes on both of
 * its transports, plus the two accepted origins of an upgrade.
 */

const OURS = 'a'.repeat(32);
const THEIRS = 'b'.repeat(32);
const UNKNOWN = 'c'.repeat(32);
const OWNER = 1;
const OTHER = 2;
const CLIENT = 'http://hub.test';
const EDITOR = 'http://editor.test';

let dir = '';
// one stand-in per editor, each answering only under its own base path, so a request routed to the
// wrong one would be answered 200 or 101 rather than 404
let standIns: Array<ReturnType<typeof Bun.serve>> = [];
let proxy: Server;
let base = '';
let windows = 0;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'editor-proxy-'));
  const ours = join(dir, 'ours.sock');
  const theirs = join(dir, 'theirs.sock');
  standIns = [serveStandIn(ours, `/${OURS}`), serveStandIn(theirs, `/${THEIRS}`)];
  const editors: Record<string, { userId: number; socket: string }> = {
    [OURS]: { userId: OWNER, socket: ours },
    [THEIRS]: { userId: OTHER, socket: theirs },
  };
  proxy = createEditorProxy({
    resolveUser: (headers) => {
      const id = Number(headers['x-test-user']);
      return Number.isInteger(id) && id > 0 ? id : null;
    },
    route: (launchId, userId) => {
      const editor = editors[launchId];
      return editor?.userId === userId ? editor.socket : null;
    },
    windowOpened: () => {
      windows += 1;
      return () => {
        windows -= 1;
      };
    },
    clientOrigins: [CLIENT],
    ownOrigin: EDITOR,
  });
  await new Promise<void>((ready) => proxy.listen(0, '127.0.0.1', ready));
  const address = proxy.address();
  base = `127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
});

afterAll(async () => {
  proxy.closeAllConnections();
  await new Promise((closed) => proxy.close(closed));
  await Promise.all(standIns.map(async (standIn) => standIn.stop(true)));
  rmSync(dir, { recursive: true, force: true });
});

const signedIn = (userId: number | null): Record<string, string> =>
  userId === null ? {} : { 'x-test-user': String(userId) };

// The status line's code of an upgrade to `path`.
const upgradeStatus = async (path: string, headers: Record<string, string>): Promise<number> => {
  const [host, port] = base.split(':');
  const lines = [
    `GET ${path} HTTP/1.1`,
    `Host: ${base}`,
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Key: ${Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64')}`,
    'Sec-WebSocket-Version: 13',
    ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
  ];
  return new Promise((resolve, reject) => {
    let head = '';
    const socket = createConnection({ host, port: Number(port) }, () => {
      socket.write(`${lines.join('\r\n')}\r\n\r\n`);
    });
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      head += chunk;
      const end = head.indexOf('\r\n');
      if (end < 0) return;
      socket.destroy();
      resolve(Number(head.slice(0, end).split(' ')[1]));
    });
    socket.on('error', reject);
  });
};

// The headers the stand-in editor received on an upgrade that went through.
const upgradeHeaders = async (headers: Record<string, string>): Promise<Record<string, string>> => {
  const Client = WebSocket as unknown as new (
    url: string,
    options: { headers: Record<string, string> },
  ) => WebSocket;
  const ws = new Client(`ws://${base}/${OURS}/`, { headers });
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
  test.each([
    ['not signed in', OURS, null, 401],
    ['a launch id nobody has', UNKNOWN, OWNER, 404],
    ["another user's editor", THEIRS, OWNER, 404],
  ])('%s is refused', async (_, launchId, userId, status) => {
    const response = await fetch(`http://${base}/${launchId}/`, { headers: signedIn(userId) });
    expect(response.status).toBe(status);
  });

  test("the owner's request arrives without the hub's sign-in, and only the hub may frame it", async () => {
    const response = await fetch(`http://${base}/${OURS}/page`, {
      headers: { ...signedIn(OWNER), cookie: 'hub_session=secret', authorization: 'Bearer hub' },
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
  test.each([
    ['not signed in', OURS, null, EDITOR, 401],
    ['from a foreign page', OURS, OWNER, 'http://evil.test', 403],
    ['to a launch id nobody has', UNKNOWN, OWNER, EDITOR, 404],
    ["to another user's editor", THEIRS, OWNER, EDITOR, 404],
  ])('%s is refused', async (_, launchId, userId, origin, status) => {
    expect(await upgradeStatus(`/${launchId}/`, { ...signedIn(userId), origin })).toBe(status);
    expect(windows).toBe(0);
  });

  test.each([
    ['its own page', EDITOR],
    ["the hub client's", CLIENT],
  ])("an upgrade from %s arrives without the hub's sign-in", async (_, origin) => {
    const seen = await upgradeHeaders({
      ...signedIn(OWNER),
      origin,
      cookie: 'hub_session=secret',
      authorization: 'Bearer hub',
    });
    expect(seen['origin']).toBe(origin);
    expect(seen['cookie']).toBeUndefined();
    expect(seen['authorization']).toBeUndefined();
  });
});
