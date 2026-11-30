import { expect } from 'bun:test';
import type { Step } from '../step';

/*
 * Migration 138 (backup progress columns). High tier (migration; data integrity). A pure add that
 * also fills lastSuccessSizeBytes from the last run, so no existing value changes and nothing needs
 * declaring. The seed leaves a succeeded last run of 12345 bytes in the row from before the up.
 */

const columnsOfBackupSettings = async (count: (sql: string) => Promise<number>): Promise<number> =>
  count(
    `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
      WHERE "table_name" = 'backupSettings'
        AND "column_name" IN ('lastSuccessSizeBytes', 'lastRunUploadedBytes')`,
  );

const step: Step = {
  seed: async (db) => {
    await db.rows(
      `UPDATE "backupSettings"
          SET "lastRunResult" = 'succeeded', "lastRunStartedAt" = now(), "lastRunSizeBytes" = 12345
        WHERE "id" = 1`,
    );
  },

  // Bug caught: the size of a run that succeeded before this migration not carried into
  // lastSuccessSizeBytes (the banner would have no size to measure the next upload against until a
  // run succeeds again), a progress value present with no run going, or a negative byte count stored.
  afterUp: async (db) => {
    await db.probe(async (q) => {
      expect(
        await q.one(
          `SELECT "lastSuccessSizeBytes", "lastRunUploadedBytes", "lastRunSizeBytes" FROM "backupSettings"`,
        ),
      ).toEqual({
        lastSuccessSizeBytes: 12345,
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
