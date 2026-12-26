import { createClient, RESP_TYPES } from 'redis';
import { cellOf } from './answer';
import type { Dialer } from './dial';
import type { DriverCall } from './driver';
import type { QueryLimits } from './limits';
import { parseCommand } from './redisCommands';
import type { DatabaseTarget } from './target';

export interface ReplyAnswer {
  reply: unknown;
  truncated: boolean;
  truncatedBecause?: string;
}

const ITEMS_PER_ROW = 2;

class ReplyBudget {
  readonly #limits: QueryLimits;
  #items = 0;
  #bytes = 0;
  #because: string | null = null;

  constructor(limits: QueryLimits) {
    this.#limits = limits;
  }

  get because(): string | null {
    return this.#because;
  }

  take(value: unknown): unknown {
    const cell = cellOf(value, this.#limits.maxCellChars);
    const size = JSON.stringify(cell).length;
    if (this.#items >= this.#limits.maxRows * ITEMS_PER_ROW) {
      this.#because = `the reply has more than ${this.#limits.maxRows * ITEMS_PER_ROW} elements`;
      return undefined;
    }
    if (this.#bytes + size > this.#limits.maxBytes && this.#items > 0) {
      this.#because = `the reply is larger than ${this.#limits.maxBytes} bytes`;
      return undefined;
    }
    this.#items += 1;
    this.#bytes += size;
    return cell;
  }
}

const capped = (value: unknown, budget: ReplyBudget): unknown => {
  if (Array.isArray(value)) {
    const out: Array<unknown> = [];
    for (const item of value) {
      const inner = capped(item, budget);
      if (budget.because !== null) break;
      out.push(inner);
    }
    return out;
  }
  if (value !== null && typeof value === 'object' && !(value instanceof Uint8Array)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      const inner = capped(item, budget);
      if (budget.because !== null) break;
      out[key] = inner;
    }
    return out;
  }
  return budget.take(value);
};

const capReply = (reply: unknown, limits: QueryLimits): ReplyAnswer => {
  const budget = new ReplyBudget(limits);
  const value = capped(reply, budget);
  const { because } = budget;
  return {
    reply: value,
    truncated: because !== null,
    ...(because === null
      ? {}
      : {
          truncatedBecause: `${because}; the rest was dropped. Use SCAN-style commands or a narrower range`,
        }),
  };
};

export const startRedis = (
  target: DatabaseTarget,
  dialer: Dialer,
  commandLine: string,
  limits: QueryLimits,
): DriverCall<ReplyAnswer> => {
  const parsed = parseCommand(commandLine);
  if (!parsed.ok) {
    return { result: Promise.reject(new Error(parsed.error)), stop: async () => Promise.resolve() };
  }
  const socket =
    'path' in dialer.endpoint
      ? { path: dialer.endpoint.path }
      : { host: dialer.endpoint.host, port: dialer.endpoint.port };
  const client = createClient({
    ...(target.username === null ? {} : { username: target.username }),
    ...(target.password === null ? {} : { password: target.password }),
    ...(target.name === null ? {} : { database: Number(target.name) }),
    socket: {
      ...socket,
      ...(dialer.tls === null ? { tls: false } : { ...dialer.tls, tls: true }),
      connectTimeout: limits.connectTimeoutMs,
      reconnectStrategy: false,
    } as never,
    disableOfflineQueue: true,
  });
  client.on('error', () => undefined);
  const result = (async (): Promise<ReplyAnswer> => {
    await client.connect();
    try {
      const reply = await client.sendCommand(parsed.args, {
        typeMapping: { [RESP_TYPES.BLOB_STRING]: String, [RESP_TYPES.SIMPLE_STRING]: String },
      });
      return capReply(reply, limits);
    } finally {
      client.destroy();
    }
  })();
  result.catch(() => undefined);
  return {
    result,
    stop: async () => {
      client.destroy();
      return Promise.resolve();
    },
  };
};
