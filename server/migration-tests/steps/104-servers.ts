import { expect, onTestFinished, spyOn } from 'bun:test';
import type { Queries } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 104 (servers, serverSettings, and the `server` secret kind), over a user with a project
 * secret and a second user. High tier (migration; these rows decide which host a login goes to and
 * which sealed key it uses). Two existing checks are redefined (secrets' kind, secretEvents' kind),
 * declared below; nothing that exists loses a row or a value.
 */

const fixture = { user: 0, other: 0, secretBefore: 0 };
const NONCE = Buffer.alloc(12, 1);
const FINGERPRINT = `SHA256:${'A'.repeat(43)}`;

// what the down prints, caught from beforeDown to afterDown
let warned: Array<string> | null = null;

const catchWarnings = (): void => {
  const lines: Array<string> = [];
  const spy = spyOn(console, 'warn').mockImplementation((...args: Array<unknown>) => {
    lines.push(String(args[0]));
  });
  onTestFinished(() => {
    spy.mockRestore();
  });
  warned = lines;
};

const serverSecret = async (queries: Queries, userId: number, kind = 'server'): Promise<number> =>
  queries.id(
    `INSERT INTO "secrets" ("userId", "kind", "name", "ciphertext", "nonce", "keyVersion",
       "multiline", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, 1, true, now(), now())`,
    [userId, kind, `key ${crypto.randomUUID()}`, Buffer.alloc(20, 2), NONCE],
  );

const insertServer = async (
  queries: Queries,
  fields: Record<string, unknown> = {},
): Promise<string | null> => {
  const row: Record<string, unknown> = {
    userId: fixture.user,
    name: `srv ${crypto.randomUUID()}`,
    host: 'build.example.com',
    sshUser: 'deploy',
    ...fields,
  };
  const names = Object.keys(row);
  return queries.refusal(
    `INSERT INTO "servers" (${names.map((name) => `"${name}"`).join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
};

const step: Step = {
  declares: {
    constraints: {
      'secrets.secrets_kind_check': "widened to take 'server'",
      'secretEvents.secretEvents_kind_check': "widened to take 'server'",
    },
  },

  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.other = await newUser(db, 'other');
    fixture.secretBefore = await db.id(
      `INSERT INTO "secrets" ("userId", "kind", "name", "ciphertext", "nonce", "keyVersion",
         "multiline", "createdAt", "updatedAt")
       VALUES ($1, 'git', 'GitHub token', $2, $3, 1, false, now(), now())`,
      [fixture.user, Buffer.alloc(20, 3), NONCE],
    );
  },

  // Bug caught: the secret from before changed; a server with a host holding a space, shell
  // characters or nothing, a port outside 1-65535, an SSH user that could be read as an option
  // (leading "-") or holds capitals; a second server of one user and name; a key that is another
  // user's secret or not of kind server; a fingerprint without a key (or a key without one), or in
  // the wrong form; a host key without its confirmation time; a login uid without its check time;
  // a key shared by two servers; the key's secret deletable while its server stands; a user's
  // delete leaving servers, settings or keys behind.
  afterUp: async (db) => {
    expect(
      await db.one(`SELECT "kind", "name" FROM "secrets" WHERE "id" = $1`, [fixture.secretBefore]),
    ).toEqual({ kind: 'git', name: 'GitHub token' });
    await db.probe(async (queries) => {
      expect(await serverSecret(queries, fixture.user)).toBeGreaterThan(0);
      expect(await insertServer(queries, { name: 'one' })).toBeNull();
      expect([
        await insertServer(queries, { name: 'one' }),
        await insertServer(queries, { host: 'bad host' }),
        await insertServer(queries, { host: 'a;b' }),
        await insertServer(queries, { host: '' }),
        await insertServer(queries, { host: '-oProxyCommand=x' }),
        await insertServer(queries, { port: 0 }),
        await insertServer(queries, { port: 65_536 }),
        await insertServer(queries, { sshUser: '-oProxyCommand=x' }),
        await insertServer(queries, { sshUser: 'Root' }),
        await insertServer(queries, { name: '  ' }),
        await insertServer(queries, { hostKey: 'ssh-ed25519 AAAA' }),
        await insertServer(queries, { loginUid: 0 }),
        await insertServer(queries, { keyFingerprint: FINGERPRINT }),
        await insertServer(queries, { userId: 0 }),
      ]).toEqual([
        'servers_userId_name_key',
        'servers_host_check',
        'servers_host_check',
        'servers_host_check',
        'servers_host_check',
        'servers_port_check',
        'servers_port_check',
        'servers_sshUser_check',
        'servers_sshUser_check',
        'servers_name_check',
        'servers_hostKey_check',
        'servers_loginUid_check',
        'servers_keyFingerprint_check',
        'servers_user_fkey',
      ]);
      const mine = await serverSecret(queries, fixture.user);
      const theirs = await serverSecret(queries, fixture.other);
      const typed = await serverSecret(queries, fixture.user, 'model');
      expect([
        await insertServer(queries, { keySecretId: theirs, keyFingerprint: FINGERPRINT }),
        await insertServer(queries, { keySecretId: typed, keyFingerprint: FINGERPRINT }),
        await insertServer(queries, { keySecretId: mine }),
        await insertServer(queries, { keySecretId: mine, keyFingerprint: 'SHA256:short' }),
        await insertServer(queries, { keySecretId: mine, keyFingerprint: FINGERPRINT }),
        await insertServer(queries, { keySecretId: mine, keyFingerprint: FINGERPRINT }),
      ]).toEqual([
        'servers_key_fkey',
        'servers_key_fkey',
        'servers_keyFingerprint_check',
        'servers_keyFingerprint_check',
        null,
        'servers_keySecretId_key',
      ]);
      expect(await queries.refusal(`DELETE FROM "secrets" WHERE "id" = $1`, [mine])).toBe(
        'servers_key_fkey',
      );
      expect(
        await queries.refusal(
          `INSERT INTO "secretEvents" ("userId", "secretId", "kind", "action", "name")
           VALUES ($1, $2, 'server', 'created', 'Server 1 key')`,
          [fixture.user, mine],
        ),
      ).toBeNull();
      expect(
        await queries.refusal(`INSERT INTO "serverSettings" ("userId") VALUES ($1)`, [
          fixture.user,
        ]),
      ).toBeNull();
      expect(
        await queries.one(`SELECT "sshEnabled" FROM "serverSettings" WHERE "userId" = $1`, [
          fixture.user,
        ]),
      ).toEqual({ sshEnabled: false });
      await queries.rows(`DELETE FROM "users" WHERE "id" = $1`, [fixture.user]);
      for (const table of ['servers', 'serverSettings']) {
        expect(
          await queries.count(`SELECT count(*)::int AS "n" FROM "${table}" WHERE "userId" = $1`, [
            fixture.user,
          ]),
        ).toBe(0);
      }
    });
  },

  // A down with a server left refuses with the count and a stray server secret refuses too; with
  // neither it runs, printing how many change log lines of the kind it deletes.
  beforeDown: async (db) => {
    const server = await db.id(
      `INSERT INTO "servers" ("userId", "name", "host", "sshUser") VALUES ($1, 'rollback', 'h', 'u')`,
      [fixture.user],
    );
    await expect(db.migrate('104-servers', 'down')).rejects.toThrow(/1 server holds its only/);
    await db.rows(`DELETE FROM "servers" WHERE "id" = $1`, [server]);
    const secret = await serverSecret(db, fixture.user);
    await expect(db.migrate('104-servers', 'down')).rejects.toThrow(
      /1 server secret remains with no server row/,
    );
    await db.rows(`DELETE FROM "secrets" WHERE "id" = $1`, [secret]);
    await db.rows(
      `INSERT INTO "secretEvents" ("userId", "secretId", "kind", "action", "name")
       VALUES ($1, NULL, 'server', 'created', 'Server 1 key')`,
      [fixture.user],
    );
    catchWarnings();
  },

  // Bug caught: a down that fails, leaves the tables, the unique key or the widened checks behind,
  // or takes the secrets that were there.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."tables"
          WHERE "table_name" IN ('servers', 'serverSettings')`,
      ),
    ).toBe(0);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "pg_constraint" WHERE "conname" = 'secrets_id_userId_kind_key'`,
      ),
    ).toBe(0);
    expect(await serverSecret(db, fixture.user).catch(() => 'refused')).toBe('refused');
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "secrets" WHERE "id" = $1`, [
        fixture.secretBefore,
      ]),
    ).toBe(1);
    // the older steps' downs (69's) count the secrets that stay, so this one's leaves too
    await db.rows(`DELETE FROM "secrets" WHERE "id" = $1`, [fixture.secretBefore]);
    expect(warned?.some((line) => line.includes('1 change log line of kind'))).toBe(true);
  },
};

export default step;
