import { afterAll, beforeAll, expect, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';

let h: Harness;

beforeAll(async () => {
  h = await startHarness({});
});

afterAll(async () => {
  await h.stop();
});

test('High: stale SSH tools after a card ends, if a trigger is not classified in database/triggerWrites.ts', async () => {
  const { sequelize } = await import('../database/models');
  const { TRIGGERS_WRITING_ONLY_THEIR_OWN_TABLE, TRIGGERS_WRITING_OTHER_TABLES } =
    await import('../database/triggerWrites');
  const triggers = await sequelize.query<{ name: string }>(
    `SELECT tgname AS name FROM pg_trigger WHERE NOT tgisinternal ORDER BY tgname`,
    { type: 'SELECT' as never },
  );
  const classified = new Set([
    ...Object.keys(TRIGGERS_WRITING_OTHER_TABLES),
    ...TRIGGERS_WRITING_ONLY_THEIR_OWN_TABLE,
  ]);
  const unclassified = triggers.map(({ name }) => name).filter((name) => !classified.has(name));
  expect(
    unclassified,
    `Trigger(s) ${unclassified.join(', ')} are not classified in server/database/triggerWrites.ts. Read what the trigger's function writes and add the trigger there: to TRIGGERS_WRITING_OTHER_TABLES with the tables it writes, or to TRIGGERS_WRITING_ONLY_THEIR_OWN_TABLE if it writes only the row's own table. A write it makes to another table is invisible to the prompt totals cache, which then serves stale totals. Do not delete this test or add a name you did not check.`,
  ).toEqual([]);
  const existing = new Set(triggers.map(({ name }) => name));
  expect([...classified].filter((name) => !existing.has(name))).toEqual([]);
});
