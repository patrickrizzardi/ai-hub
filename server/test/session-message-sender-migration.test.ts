import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Transaction } from 'sequelize';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * Migration 42 (sessionMessages.fromSessionId) on a database at 41 that already holds a transcript,
 * read through the transcript route's own code, then rolled back and applied again. High tier
 * (migration): the case names the bugs it catches. Run with the compose stack up: see harness.ts.
 */

const TARGET = '42-session-message-sender';

let db: ScratchDatabase;
let migrations: typeof import('../database/migration-utils');
let transcript: typeof import('../modules/sessions/transcript');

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

const sessionId = crypto.randomUUID();
const sender = crypto.randomUUID();
let owner: number;

// A user message entry as the CLI stores it, written as raw SQL so it works on either side of the
// migration.
const insertMessage = async (content: string, fromSessionId?: string): Promise<void> => {
  const payload = JSON.stringify({
    type: 'user',
    uuid: crypto.randomUUID(),
    timestamp: '2026-10-31T06:00:01.000Z',
    message: { role: 'user', content },
  });
  await (fromSessionId === undefined
    ? rows(
        `INSERT INTO "sessionMessages" ("sessionId", "subpath", "type", "payload", "createdAt")
         VALUES ($1, '', 'user', $2, now())`,
        [sessionId, payload],
      )
    : rows(
        `INSERT INTO "sessionMessages"
           ("sessionId", "subpath", "type", "payload", "fromSessionId", "createdAt")
         VALUES ($1, '', 'user', $2, $3, now())`,
        [sessionId, payload, fromSessionId],
      ));
};

const senderColumn = async (): Promise<Array<unknown>> =>
  rows(
    `SELECT "is_nullable" FROM "information_schema"."columns"
     WHERE "table_name" = 'sessionMessages' AND "column_name" = 'fromSessionId'`,
  );

beforeAll(async () => {
  db = await startScratchDatabase();
  migrations = await import('../database/migration-utils');
  transcript = await import('../modules/sessions/transcript');
  for (const name of await migrations.listMigrations()) {
    if (name === TARGET) break;
    await run(name, 'up');
  }
  const [user] = await rows(
    `INSERT INTO "users" ("email", "password", "name", "createdAt", "updatedAt")
     VALUES ('owner@test.local', 'x', 'u', now(), now()) RETURNING "id"`,
  );
  owner = user.id as number;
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
  // stored before senders were recorded: one the owner typed, one the hub wrapped as its own
  await insertMessage('build the login page');
  await insertMessage('<hub-message>\nAn agent you dispatched has finished.\n</hub-message>');
  await run(TARGET, 'up');
  // and every later one, so the models the transcript code reads through match the schema
  const names = await migrations.listMigrations();
  for (const name of names.slice(names.indexOf(TARGET) + 1)) await run(name, 'up');
}, 120_000);

afterAll(async () => {
  await db.stop();
}, 60_000);

const senders = async (): Promise<Array<unknown>> =>
  (await transcript.findTranscript(owner, sessionId, {})).messages.map((entry) =>
    entry.type === 'message' ? entry.from : entry.type,
  );

describe('migration 42', () => {
  // High tier. Bug caught: a column that is not nullable or gets a default, so old rows or every
  // entry that is not a session's message claim a sender; old rows not read as before (the owner's
  // as the owner's, a hub-wrapped one as the hub's); a sender written and not read back; a rollback
  // that leaves the column or loses the transcript; or an up that cannot run after its down.
  test('reads old rows as before, holds a sender, and rolls back cleanly', async () => {
    expect(await senderColumn()).toEqual([{ is_nullable: 'YES' }]);
    await insertMessage('please review', sender);
    expect(await senders()).toEqual([
      { kind: 'user' },
      { kind: 'hub' },
      { kind: 'session', sessionId: sender },
    ]);

    await run(TARGET, 'down');
    expect(await senderColumn()).toEqual([]);
    expect(await rows(`SELECT count(*)::int AS "n" FROM "sessionMessages"`)).toEqual([{ n: 3 }]);
    await run(TARGET, 'up');
    expect(await senders()).toEqual([{ kind: 'user' }, { kind: 'hub' }, { kind: 'user' }]);
  });
});
