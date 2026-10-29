import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Transaction } from 'sequelize';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * Migration 20 (the embedding columns of rules, and the trigger that nulls them), applied to a
 * database that already holds a RELEVANCE rule and an ALWAYS rule, then rolled back and applied
 * again. High tier (migration and data integrity): each case below names the bug it catches. Run
 * with the compose stack up: see harness.ts.
 */

const TARGET = '20-rule-embeddings';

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

// Whether the one rule called `name` has a vector, and the recipe it names.
const embedded = async (name: string): Promise<unknown> =>
  (
    await rows(
      `SELECT ("embedding" IS NOT NULL) AS vector, "embeddingModel" AS model
       FROM "rules" WHERE "name" = '${name}'`,
    )
  )[0];

const embed = async (name: string): Promise<void> => {
  await rows(
    `UPDATE "rules" SET "embedding" = '\\x00010203', "embeddingModel" = 'recipe-1' WHERE "name" = '${name}'`,
  );
};

const NONE = { vector: false, model: null };
const HAS = { vector: true, model: 'recipe-1' };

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
  for (const [name, trigger] of [
    ['relevant', '{"by":"RELEVANCE"}'],
    ['always', '{"by":"ALWAYS"}'],
  ] as const) {
    await rows(
      `INSERT INTO "rules" ("userId", "name", "description", "content", "trigger", "createdAt", "updatedAt")
       VALUES (${user.id}, '${name}', 'd', 'c', '${trigger}', now(), now())`,
    );
  }
  await run(TARGET, 'up');
}, 120_000);

afterAll(async () => {
  await db.stop();
}, 60_000);

describe('migration 20 on a database with rules', () => {
  // Bug caught: an existing rule arriving with a stale or default vector, so the background step
  // (which embeds only rules with no vector for the current recipe) never embeds it.
  test('existing rules start with no vector and no recipe', async () => {
    expect(await embedded('relevant')).toEqual(NONE);
    expect(await embedded('always')).toEqual(NONE);
  });

  // Bug caught: a vector surviving an edit of the text it was made from (the rule is then matched
  // on what it used to say, and nothing embeds it again).
  test.each([
    ['name', 'relevant2', `"name" = 'relevant2'`],
    ['description', 'relevant', `"description" = 'd2'`],
    ['content', 'relevant', `"content" = 'c2'`],
  ] as const)(
    'an edit of the %s nulls the vector and its recipe',
    async (_field, nameAfter, assignment) => {
      await embed('relevant');
      expect(await embedded('relevant')).toEqual(HAS);
      await rows(`UPDATE "rules" SET ${assignment} WHERE "name" = 'relevant'`);
      expect(await embedded(nameAfter)).toEqual(NONE);
      await rows(
        `UPDATE "rules" SET "name" = 'relevant', "description" = 'd', "content" = 'c'
         WHERE "name" LIKE 'relevant%'`,
      );
    },
  );

  // Bug caught: the trigger nulling a vector for an edit that is not to the text, so the rule is
  // embedded again for nothing (and, written by the worker itself, never keeps one).
  test('an edit of anything else keeps the vector', async () => {
    await embed('relevant');
    await rows(`UPDATE "rules" SET "trigger" = '{"by":"ALWAYS"}' WHERE "name" = 'relevant'`);
    await rows(`UPDATE "rules" SET "trigger" = '{"by":"RELEVANCE"}' WHERE "name" = 'relevant'`);
    expect(await embedded('relevant')).toEqual(HAS);
  });

  // Bug caught: a down migration that fails or leaves the trigger function behind, and an up that
  // cannot be applied again after it.
  test('rolls back without losing a rule, and applies again', async () => {
    await run(TARGET, 'down');
    const columns = await rows(
      `SELECT 1 FROM information_schema.columns
       WHERE "table_name" = 'rules' AND "column_name" IN ('embedding', 'embeddingModel')`,
    );
    expect(columns).toEqual([]);
    expect((await rows(`SELECT count(*) AS n FROM "rules"`))[0].n).toBe(2);
    await run(TARGET, 'up');
    expect(await embedded('relevant')).toEqual(NONE);
  });
});
