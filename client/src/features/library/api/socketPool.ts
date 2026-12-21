import type { SocketLike } from './http';
import { apiBase } from './http';

const retryFrom = 1_000;
const retryCap = 10_000;
const stableOpen = 5_000;
const sessionEnded = 1008;
const jitterSpread = 0.5;

export interface SocketRetry {
  readonly attempt: number;
  readonly at: number;
}

export interface PoolSubscriber {
  readonly onFrame: (data: unknown) => void;
  readonly onOpen: (opening: { readonly reconnected: boolean }) => void;
  readonly onDrop?: (retry: SocketRetry) => void;
}

export interface PoolSubscription {
  readonly send: (frame: string) => boolean;
  readonly reconnectNow: () => void;
  readonly unsubscribe: () => void;
}

export type SocketOpener = (url: string) => SocketLike;

interface Entry {
  readonly subscriber: PoolSubscriber;
  dropped: boolean;
  hasSent: boolean;
  notified: boolean;
}

const socketUrl = (): string => {
  const { protocol, host } = globalThis.location;
  return `${protocol === 'https:' ? 'wss' : 'ws'}://${host}${apiBase}/ws`;
};

const jittered = (base: number): number => {
  const factor = 1 - jitterSpread + Math.random() * 2 * jitterSpread;
  return Math.min(retryCap, Math.round(base * factor));
};

const typeOf = (frame: string): string | undefined => {
  try {
    const parsed: unknown = JSON.parse(frame);
    if (typeof parsed === 'object' && parsed !== null && 'type' in parsed) {
      return typeof parsed.type === 'string' ? parsed.type : undefined;
    }
  } catch {
    return undefined;
  }
  return undefined;
};

const repliesToASend = /^\{"type":"(?:sent|error)"/;

export class SocketPool {
  private readonly entries = new Set<Entry>();
  private readonly sendOwners: Array<Entry> = [];
  private readonly openSocket: SocketOpener;
  private onSessionLost: (() => void) | undefined = undefined;
  private socket: SocketLike | null = null;
  private current: { readonly socket: SocketLike; open: boolean } | null = null;
  private delay = retryFrom;
  private attempt = 0;
  private openedAt: number | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined = undefined;
  private waiting: SocketRetry | null = null;
  private running = false;

  private readonly onBrowserReturn = (): void => {
    if (document.visibilityState !== 'hidden') {
      this.reconnectNow();
    }
  };

  constructor(openSocket: SocketOpener) {
    this.openSocket = openSocket;
  }

  subscribe(subscriber: PoolSubscriber, onSessionLost: (() => void) | undefined): PoolSubscription {
    const entry: Entry = { subscriber, dropped: false, hasSent: false, notified: false };
    this.onSessionLost = onSessionLost;
    this.entries.add(entry);
    if (this.running) {
      queueMicrotask(() => {
        this.catchUp(entry);
      });
    } else {
      this.running = true;
      window.addEventListener('online', this.onBrowserReturn);
      document.addEventListener('visibilitychange', this.onBrowserReturn);
      this.connect();
    }
    return {
      send: (frame) => this.send(entry, frame),
      reconnectNow: () => {
        this.reconnectNow();
      },
      unsubscribe: () => {
        this.unsubscribe(entry);
      },
    };
  }

  private catchUp(entry: Entry): void {
    if (!this.entries.has(entry) || entry.notified) {
      return;
    }
    if (this.current?.open === true) {
      entry.notified = true;
      entry.subscriber.onOpen({ reconnected: false });
    } else if (this.waiting !== null) {
      entry.notified = true;
      entry.subscriber.onDrop?.(this.waiting);
    }
  }

  private unsubscribe(entry: Entry): void {
    this.entries.delete(entry);
    for (let index = this.sendOwners.length - 1; index >= 0; index -= 1) {
      if (this.sendOwners[index] === entry) {
        this.sendOwners.splice(index, 1);
      }
    }
    if (this.entries.size === 0) {
      queueMicrotask(() => {
        this.stopIfEmpty();
      });
    }
  }

  private stopIfEmpty(): void {
    if (this.entries.size > 0 || !this.running) {
      return;
    }
    this.running = false;
    window.removeEventListener('online', this.onBrowserReturn);
    document.removeEventListener('visibilitychange', this.onBrowserReturn);
    clearTimeout(this.timer);
    const { socket } = this;
    this.socket = null;
    this.current = null;
    this.waiting = null;
    this.delay = retryFrom;
    this.attempt = 0;
    this.openedAt = null;
    this.sendOwners.length = 0;
    socket?.close();
  }

  private send(entry: Entry, frame: string): boolean {
    const { socket } = this;
    if (this.current?.open !== true || socket === null || socket.readyState !== WebSocket.OPEN) {
      return false;
    }
    const type = typeOf(frame);
    if (type === 'send') {
      entry.hasSent = true;
      this.sendOwners.push(entry);
    } else if (type === 'subscribe') {
      entry.hasSent = true;
    }
    socket.send(frame);
    return true;
  }

  private reconnectNow(): void {
    if (this.waiting === null || this.entries.size === 0) {
      return;
    }
    clearTimeout(this.timer);
    this.connect();
  }

  private deliver(data: unknown): void {
    if (typeof data === 'string' && repliesToASend.test(data)) {
      const owner = this.sendOwners.shift();
      if (owner !== undefined) {
        owner.subscriber.onFrame(data);
        return;
      }
      for (const entry of [...this.entries]) {
        if (entry.hasSent) {
          entry.subscriber.onFrame(data);
        }
      }
      return;
    }
    for (const entry of [...this.entries]) {
      entry.subscriber.onFrame(data);
    }
  }

  private connect(): void {
    this.waiting = null;
    const socket = this.openSocket(socketUrl());
    const state = { socket, open: false };
    this.socket = socket;
    this.current = state;
    socket.onopen = (): void => {
      if (this.current !== state) {
        return;
      }
      state.open = true;
      this.openedAt = Date.now();
      for (const entry of [...this.entries]) {
        const reconnected = entry.dropped;
        entry.notified = true;
        entry.subscriber.onOpen({ reconnected });
      }
    };
    socket.onmessage = (event): void => {
      if (this.current === state) {
        this.deliver(event.data);
      }
    };
    socket.onclose = (event): void => {
      if (this.current !== state) {
        return;
      }
      this.onClosed(event.code);
    };
  }

  private onClosed(code: number): void {
    if (code === sessionEnded || this.openedAt === null) {
      this.onSessionLost?.();
    }
    this.current = null;
    this.socket = null;
    this.sendOwners.length = 0;
    for (const entry of this.entries) {
      entry.dropped = true;
    }
    if (this.openedAt !== null && Date.now() - this.openedAt >= stableOpen) {
      this.delay = retryFrom;
      this.attempt = 0;
    }
    this.openedAt = null;
    this.attempt += 1;
    const wait = jittered(this.delay);
    const retry: SocketRetry = { attempt: this.attempt, at: Date.now() + wait };
    this.waiting = retry;
    this.timer = setTimeout(() => {
      this.connect();
    }, wait);
    for (const entry of [...this.entries]) {
      entry.notified = true;
      entry.subscriber.onDrop?.(retry);
    }
    this.delay = Math.min(this.delay * 2, retryCap);
  }
}

const pools = new WeakMap<SocketOpener, SocketPool>();

export const poolFor = (openSocket: SocketOpener): SocketPool => {
  const existing = pools.get(openSocket);
  if (existing !== undefined) {
    return existing;
  }
  const created = new SocketPool(openSocket);
  pools.set(openSocket, created);
  return created;
};
