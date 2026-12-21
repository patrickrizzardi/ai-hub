import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';

import type { SocketLike } from './http';
import type { PoolSubscriber } from './socketPool';
import { poolFor } from './socketPool';

const realSetTimeout = globalThis.setTimeout;
const realRandom = Math.random;
let retries: Array<() => void> = [];
let delays: Array<number> = [];

beforeEach(() => {
  retries = [];
  delays = [];
  globalThis.setTimeout = ((callback: () => void, delay: number) => {
    retries.push(callback);
    delays.push(delay);
    return 0;
  }) as unknown as typeof setTimeout;
});

afterEach(() => {
  globalThis.setTimeout = realSetTimeout;
  Math.random = realRandom;
  setSystemTime();
});

interface Page {
  readonly sockets: Array<SocketLike & { readonly sent: Array<string>; closed: boolean }>;
  readonly opener: (url: string) => SocketLike;
}

const newPage = (): Page => {
  const sockets: Page['sockets'] = [];
  return {
    sockets,
    opener: () => {
      const socket = {
        onopen: null,
        onmessage: null,
        onclose: null,
        readyState: 1,
        sent: [] as Array<string>,
        closed: false,
        send: (data: string): void => {
          socket.sent.push(data);
        },
        close: (): void => {
          socket.closed = true;
        },
      };
      sockets.push(socket);
      return socket;
    },
  };
};

interface Recorder extends PoolSubscriber {
  readonly frames: Array<unknown>;
  readonly opens: Array<boolean>;
  readonly drops: Array<number>;
}

const recorder = (): Recorder => {
  const frames: Array<unknown> = [];
  const opens: Array<boolean> = [];
  const drops: Array<number> = [];
  return {
    frames,
    opens,
    drops,
    onFrame: (data) => frames.push(data),
    onOpen: ({ reconnected }) => opens.push(reconnected),
    onDrop: ({ attempt }) => drops.push(attempt),
  };
};

const open = (socket: SocketLike): void => socket.onopen?.(new Event('open'));
const receive = (socket: SocketLike, data: string): void =>
  socket.onmessage?.({ data } as MessageEvent);
const drop = (socket: SocketLike): void => socket.onclose?.({ code: 1006 } as CloseEvent);

// Bug: every live hook opened its own /api/v1/ws, about 11 per page load, tripping the per-IP rate limit on fast navigation. Tier: Medium (the transport of every live page).
test('hooks of one page share one socket, a late hook is told it is open, and the last to leave closes it', async () => {
  const page = newPage();
  const early = recorder();
  const late = recorder();
  const first = poolFor(page.opener).subscribe(early, undefined);
  const second = poolFor(page.opener).subscribe(recorder(), undefined);
  expect(page.sockets).toHaveLength(1);

  open(page.sockets[0] as SocketLike);
  const third = poolFor(page.opener).subscribe(late, undefined);
  expect(page.sockets).toHaveLength(1);
  expect(early.opens).toEqual([false]);
  await Promise.resolve();
  expect(late.opens).toEqual([false]);

  first.unsubscribe();
  second.unsubscribe();
  await Promise.resolve();
  expect(page.sockets[0]?.closed).toBe(false);
  third.unsubscribe();
  await Promise.resolve();
  expect(page.sockets[0]?.closed).toBe(true);
});

// Bug: React's dev double-run of an effect (unsubscribe, then subscribe in the same tick) closed the page's socket while it was still connecting and opened a second one. Tier: Medium (page load).
test('a hook that leaves and is replaced in the same tick keeps the socket', async () => {
  const page = newPage();
  const pool = poolFor(page.opener);
  const first = pool.subscribe(recorder(), undefined);
  first.unsubscribe();
  const replacement = recorder();
  pool.subscribe(replacement, undefined);
  await Promise.resolve();

  expect(page.sockets).toHaveLength(1);
  expect(page.sockets[0]?.closed).toBe(false);
  open(page.sockets[0] as SocketLike);
  expect(replacement.opens).toEqual([false]);
});

// Bug: with one socket for the page, the reply to a send reached every hook, so a second hook took another page's refusal as its own. Tier: Medium (the chat's send path).
test('a sent or error reply goes to the hook that sent, in order, and every other frame to all hooks', () => {
  const page = newPage();
  const chat = recorder();
  const dock = recorder();
  const watcher = recorder();
  const pool = poolFor(page.opener);
  const chatSocket = pool.subscribe(chat, undefined);
  const dockSocket = pool.subscribe(dock, undefined);
  pool.subscribe(watcher, undefined);
  const socket = page.sockets[0] as SocketLike;
  open(socket);

  expect(chatSocket.send(JSON.stringify({ type: 'send', text: 'a' }))).toBe(true);
  expect(dockSocket.send(JSON.stringify({ type: 'send', text: 'b' }))).toBe(true);
  receive(socket, '{"type":"sent","id":"1"}');
  receive(socket, '{"type":"error","message":"no"}');
  receive(socket, '{"type":"rowUpdated"}');

  expect(chat.frames).toEqual(['{"type":"sent","id":"1"}', '{"type":"rowUpdated"}']);
  expect(dock.frames).toEqual(['{"type":"error","message":"no"}', '{"type":"rowUpdated"}']);
  expect(watcher.frames).toEqual(['{"type":"rowUpdated"}']);
});

// Bug: a drop must reach every hook once, so each re-reads over GET on the one reconnect (the transport rule). Tier: Medium (reconnect of every live page).
test('a drop reaches every hook once and the one reconnect tells each it follows a gap', () => {
  const page = newPage();
  const one = recorder();
  const two = recorder();
  const pool = poolFor(page.opener);
  pool.subscribe(one, undefined);
  pool.subscribe(two, undefined);
  open(page.sockets[0] as SocketLike);

  drop(page.sockets[0] as SocketLike);
  expect([one.drops, two.drops]).toEqual([[1], [1]]);
  retries.at(-1)?.();
  expect(page.sockets).toHaveLength(2);
  open(page.sockets[1] as SocketLike);
  expect([one.opens, two.opens]).toEqual([
    [false, true],
    [false, true],
  ]);
});

// Bug: after several quick drops the reconnect waited up to 30 s, and all of a page's sockets retried on the same second. Tier: Medium (reconnect of every live page).
test('the retry delay doubles to a 10 s cap with up to 50% jitter, never past the cap, and restarts after 5 s open', () => {
  const page = newPage();
  poolFor(page.opener).subscribe(recorder(), undefined);
  const start = new Date('2026-12-21T12:00:00.000Z');
  setSystemTime(start);

  Math.random = () => 0;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    drop(page.sockets.at(-1) as SocketLike);
    retries.at(-1)?.();
  }
  expect(delays).toEqual([500, 1_000, 2_000, 4_000, 5_000, 5_000]);

  Math.random = () => 0.999999;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    drop(page.sockets.at(-1) as SocketLike);
    retries.at(-1)?.();
  }
  expect(Math.max(...delays.slice(6))).toBeLessThanOrEqual(10_000);
  expect(delays.at(-1)).toBe(10_000);

  Math.random = () => 0.5;
  open(page.sockets.at(-1) as SocketLike);
  setSystemTime(new Date(start.getTime() + 5_000));
  drop(page.sockets.at(-1) as SocketLike);
  expect(delays.at(-1)).toBe(1_000);
});

// Bug: a laptop waking, or a tab coming back, waited out the rest of its backoff before the page went live again. Tier: Medium (recovery of every live page).
test('coming back online or to the foreground reconnects at once instead of waiting out the delay', () => {
  const page = newPage();
  poolFor(page.opener).subscribe(recorder(), undefined);
  drop(page.sockets[0] as SocketLike);
  expect(page.sockets).toHaveLength(1);

  window.dispatchEvent(new Event('online'));
  expect(page.sockets).toHaveLength(2);

  drop(page.sockets[1] as SocketLike);
  globalThis.document.dispatchEvent(new Event('visibilitychange'));
  expect(page.sockets).toHaveLength(3);
});
