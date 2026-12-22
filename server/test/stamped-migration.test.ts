import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { QueryTypes } from 'sequelize';
import { startHarness } from './harness';
import type { Harness } from './harness';

let harness: Harness;
let directory = '';

beforeAll(async () => {
  harness = await startHarness();
  directory = await mkdtemp(join(tmpdir(), 'stamped-migrations-'));
});

afterAll(async () => {
  await harness.stop();
  await rm(directory, { recursive: true, force: true });
});

const addMigration = async (name: string): Promise<void> => {
  await writeFile(
    join(directory, `${name}.ts`),
    `export const up = async (transaction) => {
  await transaction.sequelize.query(\`INSERT INTO "stampedRuns" ("name") VALUES ('${name}')\`, { transaction });
};
export const down = async () => {};
`,
  );
};

const runsSoFar = async (): Promise<Array<string>> => {
  const { sequelize } = await import('../database/models');
  const rows = await sequelize.query<{ name: string }>(
    `SELECT "name" FROM "stampedRuns" ORDER BY "id"`,
    { type: QueryTypes.SELECT },
  );
  return rows.map((row) => row.name);
};

test('High: a stamped migration merged after a later-stamped one already applied still runs, and nothing applied runs twice', async () => {
  const { sequelize } = await import('../database/models');
  const { migrate } = await import('../database/migrate');
  await sequelize.query(
    `CREATE TABLE "stampedRuns" ("id" serial PRIMARY KEY, "name" text NOT NULL)`,
  );
  const later = '2026_12_22_100000_later_branch_merged_first';
  const earlier = '2026_12_22_090000_earlier_branch_merged_second';

  await addMigration(later);
  await migrate({ directory });
  expect(await runsSoFar()).toEqual([later]);

  await addMigration(earlier);
  await migrate({ directory });
  expect(await runsSoFar()).toEqual([later, earlier]);

  await migrate({ directory });
  expect(await runsSoFar()).toEqual([later, earlier]);
});
