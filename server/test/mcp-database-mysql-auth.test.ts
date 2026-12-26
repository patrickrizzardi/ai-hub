import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import net from 'node:net';
import { DEFAULT_LIMITS } from '../modules/mcp/database/limits';
import { runDatabaseQuery } from '../modules/mcp/database/query';
import type { DatabaseTarget } from '../modules/mcp/database/target';

/*
 * The MySQL driver's login against a server that wants the RSA-key step of caching_sha2_password
 * (a MySQL 8 login its server has not cached), played by a socket that speaks only the greeting and
 * that request. High tier (authentication, untrusted network): without TLS the hub must not ask for
 * the server's key, which anyone on the path could replace to recover the password.
 */

const adminUserId = 4245;
const PASSWORD = 'pw-never-sent-in-the-clear-9731';

const packet = (sequence: number, payload: Buffer): Buffer =>
  Buffer.concat([Buffer.from([payload.length & 0xff, payload.length >> 8, 0, sequence]), payload]);

const greeting = (): Buffer =>
  packet(
    0,
    Buffer.concat([
      Buffer.from([0x0a]),
      Buffer.from('8.4.0-fake\0'),
      Buffer.from([1, 0, 0, 0]),
      Buffer.alloc(8, 7),
      Buffer.from([0]),
      Buffer.from([0x09, 0xa2]),
      Buffer.from([0x2d]),
      Buffer.from([0x02, 0x00]),
      Buffer.from([0x28, 0x00]),
      Buffer.from([21]),
      Buffer.alloc(10, 0),
      Buffer.alloc(12, 9),
      Buffer.from([0]),
      Buffer.from('caching_sha2_password\0'),
    ]),
  );

const askForFullAuthentication = (): Buffer => packet(2, Buffer.from([0x01, 0x04]));

const afterTheRequest: Array<Buffer> = [];
let fakeServer: net.Server | null = null;
let fakePort = 0;
let adminBefore: string | undefined = undefined;

beforeAll(async () => {
  adminBefore = Bun.env['HUB_ADMIN_USER_ID'];
  Bun.env['HUB_ADMIN_USER_ID'] = String(adminUserId);
  fakeServer = net.createServer((socket) => {
    let answeredHandshake = false;
    socket.on('error', () => undefined);
    socket.on('data', (chunk: Buffer) => {
      if (answeredHandshake) {
        afterTheRequest.push(chunk);
        return;
      }
      answeredHandshake = true;
      socket.write(askForFullAuthentication());
    });
    socket.write(greeting());
  });
  await new Promise<void>((resolve) => {
    fakeServer?.listen(0, '127.0.0.1', resolve);
  });
  fakePort = (fakeServer.address() as net.AddressInfo).port;
});

afterAll(async () => {
  if (adminBefore === undefined) delete Bun.env['HUB_ADMIN_USER_ID'];
  else Bun.env['HUB_ADMIN_USER_ID'] = adminBefore;
  await new Promise((resolve) => {
    fakeServer?.close(resolve);
  });
});

const target: () => DatabaseTarget = () => ({
  userId: adminUserId,
  entryName: 'shop',
  kind: 'mysql',
  host: '127.0.0.1',
  port: fakePort,
  name: 'shop',
  username: 'reader',
  password: PASSWORD,
  tls: false,
  caPem: null,
  bastionServerId: null,
});

describe('a MySQL login that needs the server RSA key', () => {
  test('High: a plain-text entry never asks for the key, and its error says to turn TLS on', async () => {
    const outcome = await runDatabaseQuery(target(), 'SELECT 1', {
      ...DEFAULT_LIMITS,
      deadlineMs: 5000,
      connectTimeoutMs: 3000,
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.error).toContain('Turn TLS on for this entry');
    expect(outcome.error).not.toContain(PASSWORD);
    await Bun.sleep(100);
    expect(Buffer.concat(afterTheRequest).length).toBe(0);
  });
});
