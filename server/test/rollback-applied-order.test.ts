import { afterAll, beforeAll, expect, test } from 'bun:test';
import { QueryTypes } from 'sequelize';
import { startHarness } from './harness';
import type { Harness } from './harness';

let harness: Harness;

beforeAll(async () => {
  harness = await startHarness();
});

afterAll(async () => {
  await harness.stop();
});

const recordedNames = async (): Promise<Array<string>> => {
  const { sequelize } = await import('../database/models');
  const rows = await sequelize.query<{ table: string }>(
    `SELECT "table" FROM "sequelizeMeta" ORDER BY "appliedOrder"`,
    { type: QueryTypes.SELECT },
  );
  return rows.map((row) => row.table);
};

test('High: a rollback undoes the most recently applied migration even when an earlier stamp was applied after a later one', async () => {
  const { sequelize } = await import('../database/models');
  const { rollback } = await import('../database/rollback');
  const earlierStamp = '2026_12_22_090229_context_nudge_levels';
  const laterStamp = '2026_12_26_230000_mcp_database_username_optional';
  await sequelize.query(
    `UPDATE "sequelizeMeta"
        SET "appliedOrder" = nextval(pg_get_serial_sequence('"sequelizeMeta"', 'appliedOrder'))
      WHERE "table" = :earlierStamp`,
    { replacements: { earlierStamp } },
  );
  const before = await recordedNames();
  expect(before.at(-1)).toBe(earlierStamp);
  expect(before).toContain(laterStamp);

  await rollback({ all: false });

  const after = await recordedNames();
  expect(after).not.toContain(earlierStamp);
  expect(after).toContain(laterStamp);
  expect(after).toEqual(before.slice(0, -1));
});
