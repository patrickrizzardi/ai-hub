import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Transaction } from 'sequelize';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * Migration 18 (a rule's contentTokens counts its name heading too), applied to a database that
 * already holds measured rules and runbooks, then rolled back and applied again. High tier
 * (migration and data integrity): each case below names the bug it catches. Run with the compose
 * stack up: see harness.ts.
 */

const TARGET = '18-rule-content-tokens';

let db: ScratchDatabase;
let migrations: typeof import('../database/migration-utils');

// oxlint-disable-next-line typescript/no-explicit-any -- rows come back as whatever the SQL selects
const rows = async (sql: string): Promise<Array<any>> => {
  const [result] = await db.sequelize.query(sql);
  return result;
};

const run = async (name: string, direction: 'up' | 'down'): Promise<void> => {
  const migration = await migrations.loadMigration(name);
  await db.sequelize.transaction(async (transaction: Transaction) =>
    migration[direction](transaction),
  );
};

const counts = async (table: 'rules' | 'runbooks'): Promise<unknown> =>
  (await rows(`SELECT "headerTokens", "contentTokens" FROM "${table}"`))[0];

// Gives the one rule and the one runbook counts again, as the worker would.
const measureBoth = async (): Promise<void> => {
  for (const table of ['rules', 'runbooks']) {
    await rows(`UPDATE "${table}" SET "headerTokens" = 5, "contentTokens" = 50`);
  }
};

const rename = async (table: 'rules' | 'runbooks', name: string): Promise<void> => {
  await rows(`UPDATE "${table}" SET "name" = '${name}'`);
};

beforeAll(async () => {
  db = await startScratchDatabase();
  migrations = await import('../database/migration-utils');
  for (const name of await migrations.listMigrations()) {
    if (name === TARGET) break;
    await run(name, 'up');
  }
  const [user] = await rows(
    `INSERT INTO "users" ("email", "password", "name", "createdAt", "updatedAt")
     VALUES ('u@test.local', 'x', 'u', now(), now()) RETURNING "id"`,
  );
  await rows(
    `INSERT INTO "rules" ("userId", "name", "description", "content", "trigger", "createdAt", "updatedAt")
     VALUES (${user.id}, 'r', 'd', 'c', '{"by":"ALWAYS"}', now(), now())`,
  );
  await rows(
    `INSERT INTO "runbooks" ("userId", "name", "description", "content", "createdAt", "updatedAt")
     VALUES (${user.id}, 'b', 'd', 'c', now(), now())`,
  );
  await measureBoth();
  await run(TARGET, 'up');
}, 120_000);

afterAll(async () => {
  await db.stop();
}, 60_000);

describe('migration 18 on a database with measured rules and runbooks', () => {
  // Bug caught: rule counts measured on the content alone surviving the migration, so they never
  // describe the text sent (the worker only measures nulls), or runbook counts thrown away for no
  // reason.
  test("forgets every rule's content count and nothing else", async () => {
    expect(await counts('rules')).toEqual({ headerTokens: 5, contentTokens: null });
    expect(await counts('runbooks')).toEqual({ headerTokens: 5, contentTokens: 50 });
  });

  // Bug caught: a renamed rule keeping the content count of its old name, or a renamed runbook
  // losing a body count its name is not part of.
  test("a rename nulls a rule's content count, and only the header of a runbook", async () => {
    await measureBoth();
    await rename('rules', 'r2');
    await rename('runbooks', 'b2');
    expect(await counts('rules')).toEqual({ headerTokens: null, contentTokens: null });
    expect(await counts('runbooks')).toEqual({ headerTokens: null, contentTokens: 50 });
  });

  // Bug caught: a down migration that fails or leaves the new trigger behind, and an up that
  // cannot be applied again after it.
  test('rolls back to the old trigger, and applies again', async () => {
    await run(TARGET, 'down');
    await measureBoth();
    await rename('rules', 'r3');
    expect(await counts('rules')).toEqual({ headerTokens: null, contentTokens: 50 });
    await run(TARGET, 'up');
    await measureBoth();
    await rename('rules', 'r4');
    expect(await counts('rules')).toEqual({ headerTokens: null, contentTokens: null });
  });
});
