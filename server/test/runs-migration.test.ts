import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Transaction } from 'sequelize';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * Migration 34 (runs), applied to a database at 33 that holds two users' sessions, then rolled
 * back and applied again. High tier (migration): the case names the bug it catches. Run with the
 * compose stack up: see harness.ts.
 */

const TARGET = '34-runs';

let db: ScratchDatabase;
let migrations: typeof import('../database/migration-utils');

const run = async (name: string, direction: 'up' | 'down'): Promise<void> => {
  const migration = await migrations.loadMigration(name);
  await db.sequelize.transaction(async (transaction: Transaction) =>
    migration[direction](transaction),
  );
};

// oxlint-disable-next-line typescript/no-explicit-any -- rows come back as whatever the SQL selects
const rows = async (sql: string, bind: Array<unknown> = []): Promise<Array<any>> => {
  const [result] = await db.sequelize.query(sql, { bind });
  return result;
};

const fails = async (sql: string, bind: Array<unknown> = []): Promise<boolean> =>
  db.sequelize.query(sql, { bind }).then(
    () => false,
    () => true,
  );

const sessionId = crypto.randomUUID();
let owner: number;
let stranger: number;

// A run row; fails() is true when the database refuses it.
const insert = (
  values: {
    runId?: string;
    userId?: number;
    endedAt?: string | null;
    outcome?: string | null;
    error?: string | null;
    reply?: string | null;
  } = {},
): Promise<boolean> =>
  fails(
    `INSERT INTO "runs" ("runId", "sessionId", "userId", "startedAt", "endedAt", "outcome",
       "error", "reply")
     VALUES ($1, $2, $3, now(), $4, $5, $6, $7)`,
    [
      values.runId ?? crypto.randomUUID(),
      sessionId,
      values.userId ?? owner,
      values.endedAt ?? null,
      values.outcome ?? null,
      values.error ?? null,
      values.reply ?? null,
    ],
  );

const closed = { endedAt: '2026-10-29T10:00:00Z', reply: '' };

beforeAll(async () => {
  db = await startScratchDatabase();
  migrations = await import('../database/migration-utils');
  for (const name of await migrations.listMigrations()) {
    if (name === TARGET) break;
    await run(name, 'up');
  }
  const user = async (email: string): Promise<number> => {
    const [row] = await rows(
      `INSERT INTO "users" ("email", "password", "name", "createdAt", "updatedAt")
       VALUES ($1, 'x', 'u', now(), now()) RETURNING "id"`,
      [email],
    );
    return row.id as number;
  };
  owner = await user('owner@test.local');
  stranger = await user('stranger@test.local');
  const [account] = await rows(
    `INSERT INTO "accounts" ("userId", "token", "weeklyReset", "createdAt", "updatedAt")
     VALUES ($1, 't', now(), now(), now()) RETURNING "id"`,
    [owner],
  );
  await rows(
    `INSERT INTO "sessions" ("id", "accountId", "userId", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, now(), now())`,
    [sessionId, account.id, owner],
  );
}, 120_000);

afterAll(async () => {
  await db.stop();
}, 60_000);

describe('migration 34', () => {
  // High tier. Bug caught: a run recorded under another user than its session's, a run id used
  // twice, an open run that already carries an outcome or reply, a closed one with none, an error
  // on a run that did not fail, an outcome outside the five, a reply past the cap, rows outliving
  // their session, a rollback that leaves the table behind, or an up that cannot run after its down.
  test('holds each run to its session, open or closed, and rolls back cleanly', async () => {
    for (let pass = 0; pass < 2; pass += 1) {
      await run(TARGET, 'up');
      const runId = crypto.randomUUID();
      expect(await insert({ runId })).toBe(false);
      expect(await insert({ runId })).toBe(true);
      expect(await insert({ userId: stranger })).toBe(true);
      expect(await insert({ outcome: 'finished' })).toBe(true);
      expect(await insert({ reply: 'early' })).toBe(true);
      expect(await insert({ endedAt: closed.endedAt })).toBe(true);
      expect(await insert({ endedAt: closed.endedAt, outcome: 'finished' })).toBe(true);
      expect(await insert({ ...closed, outcome: 'finished' })).toBe(false);
      expect(await insert({ ...closed, outcome: 'failed', error: 'The run failed' })).toBe(false);
      expect(await insert({ ...closed, outcome: 'stopped', error: 'no' })).toBe(true);
      expect(await insert({ ...closed, outcome: 'paused' })).toBe(true);
      expect(await insert({ ...closed, outcome: 'finished', reply: 'é'.repeat(32_000) })).toBe(
        false,
      );
      expect(await insert({ ...closed, outcome: 'finished', reply: 'x'.repeat(32_001) })).toBe(
        true,
      );
      expect(await rows(`SELECT "outcome", "replyTruncated" FROM "runs" ORDER BY "id"`)).toEqual([
        { outcome: null, replyTruncated: false },
        { outcome: 'finished', replyTruncated: false },
        { outcome: 'failed', replyTruncated: false },
        { outcome: 'finished', replyTruncated: false },
      ]);
      await run(TARGET, 'down');
      expect(await rows(`SELECT to_regclass('"runs"') AS t`)).toEqual([{ t: null }]);
    }
    await run(TARGET, 'up');
    expect(await insert()).toBe(false);
    await rows(`DELETE FROM "sessions" WHERE "id" = $1`, [sessionId]);
    expect(await rows(`SELECT count(*)::int AS n FROM "runs"`)).toEqual([{ n: 0 }]);
  });
});
