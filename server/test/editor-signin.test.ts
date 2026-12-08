import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { createConnection } from 'node:net';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import type { EditorView } from '../../shared/validation/Editor';
import {
  createSession,
  deleteSession,
  findLiveSession,
  findSession,
} from '../modules/auth/sessions';
import { createEditors } from '../modules/editor/editors';
import { noPresence } from '../modules/editor/presence/presenceFeed';
import type { Editors } from '../modules/editor/editors';
import { createEditorProxy } from '../modules/editor/proxy';
import {
  createEditorSignIn,
  HUB_SESSION_CACHE_MS,
  MAX_SESSIONS_PER_USER,
  SWEEP_MS,
  TICKET_TTL_MS,
} from '../modules/editor/signIn';
import type { EditorSignIn } from '../modules/editor/signIn';
import { serveStandIn } from './editorStandIn';
import { fakeClock } from './fakeClock';
import { openSocket, startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * Signing a browser in to an editor (modules/editor/signIn.ts): the one-time ticket, its trade for
 * the hub_editor cookie on the editor's own host, and that cookie's life, through real HTTP and real
 * upgrades into the real proxy, with hub sessions in a real scratch database (findLiveSession), the
 * real editors registry (editors.ts, whose window leases decide its idle stop) and stand-in editors
 * on unix sockets (the editor is a third-party process). The clock is a fake one started at the real
 * time, the origin the sessions' dates are written from, so expiry, the hub-session cache and the
 * sweep are moved past without waiting. A session read can be held open (`holdReads`) to put a
 * sign-out or a closed connection between a read and what follows it, with no timer.
 *
 * High tier (authentication) throughout. Past the usual eight tests for one unit, because each
 * locks its own refusal or grant, none a branch of another: the trade and its cookie's attributes,
 * single use, ticket expiry, the ticket's and the cookie's launch binding, the hub cookie counting
 * for nothing, a ticket of an ended session, a deleted session, the cache against the session's own
 * end, renewal sliding the editor session, the per-user cap, the cache's pruning, the upgrade and the
 * sign-out, a sign-out racing a read, a read outlasting the cache window, a connection closed during
 * a read, and the sweep.
 */

const IDLE_MINUTES = 30;

let db: ScratchDatabase;
let dir = '';
const standIns: Array<ReturnType<typeof Bun.serve>> = [];
let proxy: Server;
let address = '';
let signIn: EditorSignIn;
let registry: Editors;
const pushed: Array<EditorView> = [];
const clock = fakeClock(Date.now());
let userId = 0;
let otherUserId = 0;
// the owner's hub session: its id, and its token as the hub_session cookie carries it
let hubSessionId = 0;
let hubToken = '';
// the owner's editors of projects 1, 2 and 3: launch id and host
const launch: Record<number, { id: string; host: string }> = {};

// While set, every session read waits for `release` once it has its answer, and `started` resolves
// when the first one gets there.
let held: { started: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> } | null =
  null;
const holdReads = (): NonNullable<typeof held> => {
  held = { started: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
  return held;
};

// one turn of the event loop, so promise chains a release started run to their end
const settle = async (): Promise<void> =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

beforeAll(async () => {
  db = await startScratchDatabase();
  const { default: User } = await import('../database/models/User');
  const newUser = async (): Promise<number> => {
    const id = crypto.randomUUID();
    return (await User.create({ email: `${id}@test.local`, password: 'unused', name: id })).id;
  };
  userId = await newUser();
  otherUserId = await newUser();
  hubToken = await createSession(userId);
  hubSessionId = (await findSession(hubToken))?.id ?? 0;
  dir = mkdtempSync(join(tmpdir(), 'editor-signin-'));
  signIn = createEditorSignIn({
    clock,
    liveSession: async (id) => {
      const found = await findLiveSession(id);
      const hold = held;
      if (hold !== null) {
        hold.started.resolve();
        await hold.release.promise;
      }
      return found;
    },
  });
  registry = createEditors({
    presence: noPresence,
    clock,
    idleMinutes: () => IDLE_MINUTES,
    origin: (projectId) => `http://p${projectId}.editor.test:3300`,
    writeWorkspace: async () => Promise.resolve(),
    place: async () =>
      Promise.resolve({
        gitDir: '/r',
        roots: [{ worktreeId: 1, path: '/w', branch: 'main', ownerWorktree: true }],
      }),
    publish: (_, view) => {
      pushed.push(view);
    },
    launch: async ({ launchId }) => {
      const socket = join(dir, `${launchId}.sock`);
      standIns.push(serveStandIn(socket, `/${launchId}`));
      const ended = Promise.withResolvers<string>();
      return Promise.resolve({
        socket,
        ended: ended.promise,
        stop: async () => {
          ended.resolve('stopped');
          return Promise.resolve();
        },
      });
    },
  });
  for (const projectId of [1, 2, 3]) {
    await registry.open(userId, projectId);
    while (registry.statusOf(userId, projectId).state === 'starting') await settle();
    const url = new URL(registry.statusOf(userId, projectId).url ?? '');
    launch[projectId] = { id: url.pathname.slice(1, -1), host: url.host };
  }
  proxy = createEditorProxy({
    signIn,
    route: registry.route,
    windowOpened: registry.windowOpened,
    clientOrigins: ['http://hub.test'],
  });
  await new Promise<void>((ready) => proxy.listen(0, '127.0.0.1', ready));
  const bound = proxy.address();
  address = `127.0.0.1:${typeof bound === 'object' && bound !== null ? bound.port : 0}`;
});

afterAll(async () => {
  await registry.stopAll('The test is over');
  proxy.closeAllConnections();
  await new Promise((closed) => proxy.close(closed));
  await Promise.all(standIns.map(async (standIn) => standIn.stop(true)));
  rmSync(dir, { recursive: true, force: true });
  await db.stop();
});

const A = (): { id: string; host: string } => launch[1] ?? { id: '', host: '' };
const B = (): { id: string; host: string } => launch[2] ?? { id: '', host: '' };
const C = (): { id: string; host: string } => launch[3] ?? { id: '', host: '' };

const ticketFor = (launchId: string, session = hubSessionId): string =>
  signIn.mint({ userId, launchId, hubSessionId: session });

const newHubSession = async (): Promise<number> =>
  (await findSession(await createSession(userId)))?.id ?? 0;

// Sets a hub session's end in the database.
const endsAt = async (session: number, at: Date): Promise<void> => {
  const { default: AuthSession } = await import('../database/models/AuthSession');
  await AuthSession.update({ expiresAt: at }, { where: { id: session } });
};

// A GET of `path` on `host`, unfollowed, with these extra headers.
const get = async (
  path: string,
  host: string,
  headers: Record<string, string> = {},
): Promise<Response> =>
  fetch(`http://${address}${path}`, { headers: { host, ...headers }, redirect: 'manual' });

// The `hub_editor=<token>` pair a ticket's trade sets, to send back as a Cookie header.
const trade = async (launchId: string, host: string, ticket: string): Promise<string> => {
  const answer = await get(`/${launchId}/?ticket=${ticket}`, host);
  expect(answer.status).toBe(302);
  return (answer.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
};

// A raw websocket upgrade of `path` on `host`: the client's socket, and the status it is answered
// with (0 when the connection ends with none).
const rawUpgrade = (
  path: string,
  host: string,
  headers: Record<string, string> = {},
): { socket: Socket; status: Promise<number> } => {
  const [ip, port] = address.split(':');
  const lines = [
    `GET ${path} HTTP/1.1`,
    `Host: ${host}`,
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Key: ${Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64')}`,
    'Sec-WebSocket-Version: 13',
    ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
  ];
  const socket = createConnection({ host: ip, port: Number(port) }, () => {
    socket.write(`${lines.join('\r\n')}\r\n\r\n`);
  });
  const status = new Promise<number>((resolve) => {
    let head = '';
    socket.setEncoding('latin1');
    socket.on('data', (chunk: string) => {
      head += chunk;
      if (!head.includes('\r\n')) return;
      socket.destroy();
      resolve(Number(head.split(' ')[1]));
    });
    socket.on('error', () => undefined);
    socket.on('close', () => {
      resolve(0);
    });
  });
  return { socket, status };
};

// Bug caught: a trade that leaves the ticket in the redirect or lets it be cached or sent on, sets
// a cookie a script, another host or another site can read or that a browser refuses in the hub's
// frame (docs/editor.md has why each attribute), or a cookie the proxy then does not accept.
test('a ticket is traded for the hub_editor cookie on its launch, and the redirect drops it', async () => {
  const a = A();
  const answer = await get(`/${a.id}/?ticket=${ticketFor(a.id)}`, a.host);
  expect(answer.status).toBe(302);
  expect(answer.headers.get('location')).toBe(`/${a.id}/`);
  expect(answer.headers.get('cache-control')).toBe('no-store');
  expect(answer.headers.get('referrer-policy')).toBe('no-referrer');
  const cookie = answer.headers.get('set-cookie') ?? '';
  const [pair, ...attributes] = cookie.split('; ');
  expect(pair).toMatch(/^hub_editor=[A-Za-z0-9_-]{43}$/);
  expect(attributes).toEqual([
    `Path=/${a.id}/`,
    'HttpOnly',
    'SameSite=None',
    'Secure',
    'Partitioned',
  ]);
  const page = await get(`/${a.id}/`, a.host, { cookie: pair ?? '' });
  expect(page.status).toBe(200);
  expect(((await page.json()) as { headers: Record<string, string> }).headers['cookie']).toBe(
    undefined,
  );
});

// Bug caught: a ticket that works twice (a leaked url replayed after the owner's load).
test('a ticket works once', async () => {
  const a = A();
  const ticket = ticketFor(a.id);
  await trade(a.id, a.host, ticket);
  const again = await get(`/${a.id}/?ticket=${ticket}`, a.host);
  expect(again.status).toBe(401);
  expect(again.headers.get('set-cookie')).toBeNull();
});

// Bug caught: a ticket honoured past its 30 seconds.
test('an expired ticket is refused', async () => {
  const a = A();
  const ticket = ticketFor(a.id);
  clock.advance(TICKET_TTL_MS);
  const late = await get(`/${a.id}/?ticket=${ticket}`, a.host);
  expect(late.status).toBe(401);
  expect(late.headers.get('set-cookie')).toBeNull();
});

// Bug caught: a ticket for one editor signing the browser in to another of the owner's.
test('a ticket for launch A does not open launch B', async () => {
  const b = B();
  const crossed = await get(`/${b.id}/?ticket=${ticketFor(A().id)}`, b.host);
  expect(crossed.status).toBe(401);
  expect(crossed.headers.get('set-cookie')).toBeNull();
});

// Bug caught: an editor session checked for the user only, so one editor's cookie (which a project's
// code there can make the browser replay) opens another editor; or a launch served on another host.
test("launch A's cookie is refused on launch B's path, and on A's path on B's host", async () => {
  const [a, b] = [A(), B()];
  const cookie = await trade(a.id, a.host, ticketFor(a.id));
  expect((await get(`/${b.id}/`, b.host, { cookie })).status).toBe(401);
  expect((await get(`/${a.id}/`, b.host, { cookie })).status).toBe(404);
  expect((await get(`/${a.id}/`, a.host, { cookie })).status).toBe(200);
});

// Bug caught: the proxy still reading the hub's own session cookie, which would make every
// editor's code a page the hub's cookie reaches.
test('the hub_session cookie alone is not accepted on the editor host', async () => {
  const a = A();
  const answer = await get(`/${a.id}/`, a.host, { cookie: `hub_session=${hubToken}` });
  expect(answer.status).toBe(401);
});

// Bug caught: a ticket minted before a sign-out still redeemable after it (the sign-out drops the
// session's tickets, and redeem checks the session's end).
test('a ticket whose hub session was signed out is refused and opens nothing', async () => {
  const a = A();
  const session = await newHubSession();
  const ticket = ticketFor(a.id, session);
  signIn.endHubSession(session);
  const before = signIn.held().sessions;
  const answer = await get(`/${a.id}/?ticket=${ticket}`, a.host);
  expect(answer.status).toBe(401);
  expect(signIn.held().sessions).toBe(before);
});

// Bug caught: an editor cookie that outlives the sign-in it came from (signed out elsewhere, the
// user deleted).
test("after the hub session is deleted, the editor's cookie is refused", async () => {
  const a = A();
  const session = await newHubSession();
  const cookie = await trade(a.id, a.host, ticketFor(a.id, session));
  expect((await get(`/${a.id}/`, a.host, { cookie })).status).toBe(200);
  await deleteSession(session);
  clock.advance(HUB_SESSION_CACHE_MS);
  expect((await get(`/${a.id}/`, a.host, { cookie })).status).toBe(401);
});

// Bug caught: a cached read honoured past the hub session's own end, because the cache window (5 s)
// has not run out.
test('a cached read is not honoured past the hub session’s own end', async () => {
  const a = A();
  const session = await newHubSession();
  await endsAt(session, new Date(clock.now() + 3000));
  const cookie = await trade(a.id, a.host, ticketFor(a.id, session));
  // the session is over in the database too; the cache alone still says live
  await endsAt(session, new Date(Date.now() - 1000));
  clock.advance(3000);
  expect((await get(`/${a.id}/`, a.host, { cookie })).status).toBe(401);
});

// Bug caught: an editor session kept to its hub session's end as first read, so once the hub
// session is renewed the editor session is still dropped at the old end by the next prune.
test('a renewed hub session keeps its editor session past the old end', async () => {
  const a = A();
  const session = await newHubSession();
  await endsAt(session, new Date(clock.now() + 3000));
  const cookie = await trade(a.id, a.host, ticketFor(a.id, session));
  await endsAt(session, new Date(clock.now() + 3_600_000));
  clock.advance(3000);
  expect((await get(`/${a.id}/`, a.host, { cookie })).status).toBe(200);
  // another trade prunes the editor sessions past their end
  await trade(a.id, a.host, ticketFor(a.id, session));
  expect((await get(`/${a.id}/`, a.host, { cookie })).status).toBe(200);
});

// Bug caught: one cap for everyone, so a user signing in over and over pushes every other user's
// editor sessions out.
test("a user past their cap loses their own oldest editor session, never another user's", async () => {
  const launchId = A().id;
  const otherSession = (await findSession(await createSession(otherUserId)))?.id ?? 0;
  const startFor = async (owner: number, session: number): Promise<string> => {
    const ticket = signIn.mint({ userId: owner, launchId, hubSessionId: session });
    const caller = await signIn.redeem(ticket, launchId);
    if (caller === null) throw new Error('the ticket was refused');
    return signIn.startSession(caller) ?? '';
  };
  const theirs = await startFor(otherUserId, otherSession);
  const first = await startFor(userId, hubSessionId);
  for (let at = 0; at < MAX_SESSIONS_PER_USER; at += 1) await startFor(userId, hubSessionId);
  expect(await signIn.authenticate(theirs, launchId)).not.toBeNull();
  expect(await signIn.authenticate(first, launchId)).toBeNull();
});

// Bug caught: cached reads of hub sessions kept for good, one per session ever seen.
test('cached reads past the cache window are dropped', async () => {
  const a = A();
  clock.advance(HUB_SESSION_CACHE_MS);
  // the trade reads its own hub session afresh, then prunes every other cached read
  await trade(a.id, a.host, ticketFor(a.id));
  expect(signIn.held().hubSessions).toBe(1);
});

// Bug caught: an upgrade let through without the cookie or on a ticket, or an open window left
// running after its sign-in ended (the logout route's endHubSession).
test('a websocket upgrade needs the cookie, and closes when its hub session ends', async () => {
  const a = A();
  expect(await rawUpgrade(`/${a.id}/?ticket=${ticketFor(a.id)}`, a.host).status).toBe(401);
  expect(await rawUpgrade(`/${a.id}/`, a.host).status).toBe(401);
  const session = await newHubSession();
  const cookie = await trade(a.id, a.host, ticketFor(a.id, session));
  const window = openSocket(`ws://${address}/${a.id}/`, { host: a.host, cookie });
  await window.opened;
  const closed = new Promise((resolve) => {
    window.socket.addEventListener('close', resolve);
  });
  signIn.endHubSession(session);
  await closed;
  expect(await rawUpgrade(`/${a.id}/`, a.host, { cookie }).status).toBe(401);
});

// Bug caught: a read of the hub session that began before a sign-out and finished after it,
// writing the session back as live and letting the redeem it served start an editor session, or the
// upgrade it served open a window that stays until the sweep.
test('a sign-out during a session read leaves no cached read, editor session or window', async () => {
  const a = A();
  const session = await newHubSession();
  const ticket = ticketFor(a.id, session);
  const before = signIn.held();
  let hold = holdReads();
  const redeemed = get(`/${a.id}/?ticket=${ticket}`, a.host);
  await hold.started.promise;
  signIn.endHubSession(session);
  held = null;
  hold.release.resolve();
  expect((await redeemed).status).toBe(401);
  expect(signIn.held()).toMatchObject({
    sessions: before.sessions,
    hubSessions: before.hubSessions,
  });

  const other = await newHubSession();
  const cookie = await trade(a.id, a.host, ticketFor(a.id, other));
  clock.advance(HUB_SESSION_CACHE_MS);
  hold = holdReads();
  const upgraded = rawUpgrade(`/${a.id}/`, a.host, { cookie });
  await hold.started.promise;
  signIn.endHubSession(other);
  held = null;
  hold.release.resolve();
  expect(await upgraded.status).toBe(401);
  expect(signIn.held().windows).toBe(0);
});

// Bug caught: a redeem whose read took the cache window or longer starting an editor session that
// is already expired (its end looked up in a cache the start had just pruned), so the next start of
// anyone's drops it and the owner is signed out of the editor while still signed in to the hub.
test('a redeem whose session read outlasts the cache window still signs the browser in', async () => {
  const a = A();
  const ticket = ticketFor(a.id, await newHubSession());
  const hold = holdReads();
  const traded = get(`/${a.id}/?ticket=${ticket}`, a.host);
  await hold.started.promise;
  clock.advance(HUB_SESSION_CACHE_MS + 1);
  held = null;
  hold.release.resolve();
  const answer = await traded;
  expect(answer.status).toBe(302);
  const cookie = (answer.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const otherSession = (await findSession(await createSession(otherUserId)))?.id ?? 0;
  const caller = await signIn.redeem(
    signIn.mint({ userId: otherUserId, launchId: a.id, hubSessionId: otherSession }),
    a.id,
  );
  expect(caller === null ? null : signIn.startSession(caller)).not.toBeNull();
  expect((await get(`/${a.id}/`, a.host, { cookie })).status).toBe(200);
});

// Bug caught: a hub session that ends without a sign-out (expired, its user deleted) leaving its
// open editor windows running, because nothing reads it again while the socket sends no request;
// or a sweep that never starts.
test('the sweep closes the windows of a hub session that expired without a sign-out', async () => {
  const b = B();
  const session = await newHubSession();
  const cookie = await trade(b.id, b.host, ticketFor(b.id, session));
  const window = openSocket(`ws://${address}/${b.id}/`, { host: b.host, cookie });
  await window.opened;
  const closed = new Promise((resolve) => {
    window.socket.addEventListener('close', resolve);
  });
  await endsAt(session, new Date(Date.now() - 1000));
  const stop = signIn.startSweeping();
  clock.advance(SWEEP_MS);
  await closed;
  stop();
  expect(signIn.held().windows).toBe(0);
});

// Last: it moves the clock past the editors' idle timeout. Bug caught: an upgrade whose browser
// went while its session was read still taking a window and the editor's lease, which then never
// idles out.
test('a connection closed during the session read takes no window and no lease', async () => {
  const c = C();
  const cookie = await trade(c.id, c.host, ticketFor(c.id));
  clock.advance(HUB_SESSION_CACHE_MS);
  const serverSide = Promise.withResolvers<Duplex>();
  const capture = (_: unknown, socket: Duplex): void => {
    serverSide.resolve(socket);
  };
  proxy.prependListener('upgrade', capture);
  const hold = holdReads();
  const upgraded = rawUpgrade(`/${c.id}/`, c.host, { cookie });
  await hold.started.promise;
  const accepted = await serverSide.promise;
  proxy.off('upgrade', capture);
  // Bun's server socket says the peer went with 'end' while an upgrade is pending
  const gone = new Promise((resolve) => {
    accepted.once('end', resolve);
    accepted.once('close', resolve);
  });
  upgraded.socket.destroy();
  await gone;
  held = null;
  hold.release.resolve();
  await settle();
  expect(signIn.held().windows).toBe(0);
  clock.advance(IDLE_MINUTES * 60_000);
  await settle();
  expect(pushed.some((view) => view.projectId === 3 && view.state === 'stopped')).toBe(true);
});
