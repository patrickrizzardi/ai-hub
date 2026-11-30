import { expect } from 'bun:test';
import type { Step } from '../step';

/*
 * Migration 138 (backup progress columns). High tier (migration; data integrity). A pure add that
 * also fills lastSuccessSizeBytes from the last run, so no existing value changes and nothing needs
 * declaring. The seed leaves a succeeded last run of 12345 bytes that took 1 second in the row from before the up.
 */

const columnsOfBackupSettings = async (count: (sql: string) => Promise<number>): Promise<number> =>
  count(
    `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
      WHERE "table_name" = 'backupSettings'
        AND "column_name" IN ('lastSuccessSizeBytes', 'lastSuccessDurationMs', 'lastRunUploadedBytes')`,
  );

const step: Step = {
  seed: async (db) => {
    await db.rows(
      `UPDATE "backupSettings"
          SET "lastRunResult" = 'succeeded', "lastRunStartedAt" = now() - interval '5 minutes',
              "lastRunFinishedAt" = now() - interval '4 minutes 59 seconds', "lastRunSizeBytes" = 12345
        WHERE "id" = 1`,
    );
  },

  // Bug caught: the size of a run that succeeded before this migration not carried into
  // lastSuccessSizeBytes or lastSuccessDurationMs (the banner would have no size or time to show until a
  // run succeeds again), a progress value present with no run going, or a negative byte count stored.
  afterUp: async (db) => {
    await db.probe(async (q) => {
      expect(
        await q.one(
          `SELECT "lastSuccessSizeBytes", "lastSuccessDurationMs", "lastRunUploadedBytes", "lastRunSizeBytes" FROM "backupSettings"`,
        ),
      ).toEqual({
        lastSuccessSizeBytes: 12345,
        lastSuccessDurationMs: 1000,
        lastRunUploadedBytes: null,
        lastRunSizeBytes: 12345,
      });
      expect(
        await q.refusal(
          `UPDATE "backupSettings" SET "lastSuccessSizeBytes" = -1 WHERE "id" = 1`,
          [],
        ),
      ).toBe('backupSettings_lastSuccessSizeBytes_check');
      expect(
        await q.refusal(
          `UPDATE "backupSettings" SET "lastSuccessDurationMs" = -1 WHERE "id" = 1`,
          [],
        ),
      ).toBe('backupSettings_lastSuccessDurationMs_check');
      expect(
        await q.refusal(
          `UPDATE "backupSettings" SET "lastRunUploadedBytes" = -1 WHERE "id" = 1`,
          [],
        ),
      ).toBe('backupSettings_lastRunUploadedBytes_check');
    });
  },

  // Bug caught: a down that fails or leaves a column behind.
  afterDown: async (db) => {
    expect(await columnsOfBackupSettings(async (sql) => db.count(sql))).toBe(0);
  },
};

export default step;
