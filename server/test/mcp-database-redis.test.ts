import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import net from 'node:net';
import { createClient } from 'redis';
import { DEFAULT_LIMITS } from '../modules/mcp/database/limits';
import type { QueryLimits } from '../modules/mcp/database/limits';
import { runDatabaseQuery } from '../modules/mcp/database/query';
import { parseCommand } from '../modules/mcp/database/redisCommands';
import type { DatabaseTarget } from '../modules/mcp/database/target';

/*
 * A read on a real Redis-compatible server (the project's Dragonfly) through the hub's own limits
 * (modules/mcp/database). High tier (untrusted input from an agent's session): only read commands
 * leave the hub, whatever the login's ACL allows, and a reply is cut.
 */

const adminUserId = 4243;
const keyPrefix = `mcp:${crypto.randomUUID()}`;
const cacheUrl = new URL(
  Bun.env['DRAGONFLY_URL'] ?? Bun.env['REDIS_URL'] ?? 'redis://127.0.0.1:6379',
);

const target = (overrides: Partial<DatabaseTarget> = {}): DatabaseTarget => ({
  userId: adminUserId,
  entryName: 'cache',
  kind: 'redis',
  host: cacheUrl.hostname,
  port: Number(cacheUrl.port === '' ? 6379 : cacheUrl.port),
  name: null,
  username: decodeURIComponent(cacheUrl.username === '' ? 'default' : cacheUrl.username),
  password: cacheUrl.password === '' ? null : decodeURIComponent(cacheUrl.password),
  tls: false,
  caPem: null,
  bastionServerId: null,
  ...overrides,
});

const quick = (overrides: Partial<QueryLimits> = {}): QueryLimits => ({
  ...DEFAULT_LIMITS,
  deadlineMs: 2500,
  connectTimeoutMs: 2000,
  ...overrides,
});

const answerOf = async (command: string, overrides: Partial<DatabaseTarget> = {}) => {
  const outcome = await runDatabaseQuery(target(overrides), command, quick());
  if (!outcome.ok) throw new Error(`expected a reply, got: ${outcome.error}`);
  return JSON.parse(outcome.text) as {
    reply: unknown;
    truncated: boolean;
    truncatedBecause?: string;
  };
};

const admin = createClient({ url: cacheUrl.toString() });
let adminBefore: string | undefined = undefined;

beforeAll(async () => {
  adminBefore = Bun.env['HUB_ADMIN_USER_ID'];
  Bun.env['HUB_ADMIN_USER_ID'] = String(adminUserId);
  await admin.connect();
  await admin.set(`${keyPrefix}:greeting`, 'hello world');
  await admin.hSet(`${keyPrefix}:user`, { name: 'Ada', born: '1815' });
  await admin.rPush(
    `${keyPrefix}:list`,
    Array.from({ length: 3000 }, (_, index) => `item ${index}`),
  );
});

afterAll(async () => {
  if (adminBefore === undefined) delete Bun.env['HUB_ADMIN_USER_ID'];
  else Bun.env['HUB_ADMIN_USER_ID'] = adminBefore;
  const keys = await admin.keys(`${keyPrefix}:*`);
  if (keys.length > 0) await admin.del(keys);
  admin.destroy();
});

describe('reads', () => {
  test('GET, a quoted key and HGETALL answer', async () => {
    expect((await answerOf(`GET ${keyPrefix}:greeting`)).reply).toBe('hello world');
    expect((await answerOf(`GET "${keyPrefix}:greeting"`)).reply).toBe('hello world');
    expect((await answerOf(`HGETALL ${keyPrefix}:user`)).reply).toEqual([
      'name',
      'Ada',
      'born',
      '1815',
    ]);
  });

  test('a missing key is null', async () => {
    expect((await answerOf(`GET ${keyPrefix}:missing`)).reply).toBeNull();
  });
});

describe('writes and everything that is not a plain read', () => {
  test.each([
    `SET ${keyPrefix}:greeting changed`,
    `DEL ${keyPrefix}:greeting`,
    `FLUSHALL`,
    `EVAL "return redis.call('set','k','v')" 0`,
    `KEYS *`,
    `CONFIG SET save ""`,
  ])('%s is refused before anything is sent', async (command) => {
    const outcome = await runDatabaseQuery(target(), command, quick());
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error).toContain('is not a command this tool sends');
    expect(await admin.get(`${keyPrefix}:greeting`)).toBe('hello world');
  });

  test('a second command after a newline is part of the arguments, not a command', async () => {
    expect(parseCommand(`GET a\nSET b c`)).toEqual({
      ok: true,
      args: ['GET', 'a', 'SET', 'b', 'c'],
    });
  });

  test('an unclosed quote is an error', () => {
    expect(parseCommand('GET "abc')).toEqual({
      ok: false,
      error: 'A quote in the command is not closed',
    });
  });
});

describe('the size limits', () => {
  test('a long list is cut at the element limit', async () => {
    const answer = await answerOf(`LRANGE ${keyPrefix}:list 0 -1`);
    expect((answer.reply as Array<string>).length).toBe(DEFAULT_LIMITS.maxRows * 2);
    expect(answer.truncated).toBe(true);
  });

  test('a big value is cut', async () => {
    await admin.set(`${keyPrefix}:big`, 'z'.repeat(2_000_000));
    const answer = await answerOf(`GET ${keyPrefix}:big`);
    expect((answer.reply as string).length).toBeLessThan(DEFAULT_LIMITS.maxCellChars + 20);
  });
});

describe('failures', () => {
  test('a wrong password is a one-line error without the password', async () => {
    const outcome = await runDatabaseQuery(
      target({ password: 'wrong-password-xyz' }),
      'PING',
      quick(),
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error).not.toContain('wrong-password-xyz');
  });

  test('a server that accepts and never answers is answered at the deadline', async () => {
    const silent = net.createServer(() => undefined);
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = silent.address() as net.AddressInfo;
      const startedAt = performance.now();
      const outcome = await runDatabaseQuery(
        target({ host: '127.0.0.1', port }),
        'PING',
        quick({ deadlineMs: 1000, connectTimeoutMs: 30_000 }),
      );
      expect(outcome.ok).toBe(false);
      expect(performance.now() - startedAt).toBeLessThan(5000);
    } finally {
      silent.close();
    }
  });
});

describe('a Redis entry without a username', () => {
  test('High: logs in with the password alone (AUTH <password>), not as a made-up user', async () => {
    const received: Array<string> = [];
    const recorder = net.createServer((socket) => {
      socket.on('error', () => undefined);
      socket.on('data', (chunk) => {
        received.push(chunk.toString());
        socket.write('-ERR stop\r\n');
      });
    });
    await new Promise<void>((resolve) => {
      recorder.listen(0, '127.0.0.1', resolve);
    });
    const { port } = recorder.address() as net.AddressInfo;
    const outcome = await runDatabaseQuery(
      target({ host: '127.0.0.1', port, username: null, password: 'secret-pw-4471' }),
      'GET key',
      quick(),
    );
    await new Promise((resolve) => {
      recorder.close(resolve);
    });
    expect(outcome.ok).toBe(false);
    expect(received[0]?.startsWith('*2\r\n$4\r\nAUTH\r\n$14\r\nsecret-pw-4471\r\n')).toBe(true);
  });
});
