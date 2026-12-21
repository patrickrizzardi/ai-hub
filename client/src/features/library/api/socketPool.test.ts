import { afterEach, beforeEach, expect, test } from 'bun:test';

import type { SocketLike } from './http';
import type { PoolSubscriber } from './socketPool';
import { poolFor } from './socketPool';

const realSetTimeout = globalThis.setTimeout;
let retries: Array<() => void> = [];

beforeEach(() => {
  retries = [];
  globalThis.setTimeout = ((callback: () => void) => {
    retries.push(callback);
    return 0;
  }) as unknown as typeof setTimeout;
});

afterEach(() => {
  globalThis.setTimeout = realSetTimeout;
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
test('hooks of one page share one socket, a late hook is told it is open, and the last to leave closes it', () => {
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
  expect(late.opens).toEqual([false]);

  first.unsubscribe();
  expect(page.sockets[0]?.closed).toBe(false);
  second.unsubscribe();
  expect(page.sockets[0]?.closed).toBe(false);
  third.unsubscribe();
  expect(page.sockets[0]?.closed).toBe(true);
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
