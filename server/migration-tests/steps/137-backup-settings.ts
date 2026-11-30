import { expect } from 'bun:test';
import type { Queries } from '../db';
import type { Step } from '../step';

/*
 * Migration 137 (backupSettings). High tier (migration; credentials at rest; data integrity). A pure
 * add: no row is lost or rewritten, which the chain's judgement of the up shows with no declaration
 * here. The down drops the table with the settings in it, its documented effect.
 */

const updateRow = async (q: Queries, set: string): Promise<string | null> =>
  q.refusal(`UPDATE "backupSettings" SET ${set} WHERE "id" = 1`, []);

const step: Step = {
  // Bug caught: no settings row to read (every read would have to create it), the row starting
  // with a retention other than 14 days, or a second row making "the" settings ambiguous; a run
  // time that is not a time of day, or a retention that is not positive, stored; a credential
  // stored with its nonce or key version missing, which could never be opened; a status that
  // names a result and no start.
  afterUp: async (db) => {
    await db.probe(async (q) => {
      const [row] = await q.rows(
        `SELECT "retentionDays", "runTime", "keyPrefix", "accessKeyIdCiphertext", "lastRunResult"
           FROM "backupSettings"`,
        [],
      );
      expect(row).toEqual({
        retentionDays: 14,
        runTime: '03:00',
        keyPrefix: '',
        accessKeyIdCiphertext: null,
        lastRunResult: null,
      });
      expect(await q.refusal(`INSERT INTO "backupSettings" ("id") VALUES (2)`, [])).toBe(
        'backupSettings_id_check',
      );
      expect(await updateRow(q, `"runTime" = '24:00'`)).toBe('backupSettings_runTime_check');
      expect(await updateRow(q, `"runTime" = '3:00'`)).toBe('backupSettings_runTime_check');
      expect(await updateRow(q, `"retentionDays" = 0`)).toBe('backupSettings_retentionDays_check');
      expect(await updateRow(q, `"accessKeyIdCiphertext" = '\\x01'::bytea`)).toBe(
        'backupSettings_accessKeyId_sealed_check',
      );
      expect(
        await updateRow(
          q,
          `"secretAccessKeyCiphertext" = '\\x01'::bytea, "secretAccessKeyNonce" = '\\x02'::bytea, "secretAccessKeyKeyVersion" = 1`,
        ),
      ).toBeNull();
      expect(await updateRow(q, `"lastRunResult" = 'failed'`)).toBe('backupSettings_lastRun_check');
      expect(await updateRow(q, `"lastRunResult" = 'other', "lastRunStartedAt" = now()`)).toBe(
        'backupSettings_lastRunResult_check',
      );
    });
  },

  // Bug caught: a down that fails, or leaves the table behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."tables"
          WHERE "table_name" = 'backupSettings'`,
      ),
    ).toBe(0);
  },
};

export default step;
