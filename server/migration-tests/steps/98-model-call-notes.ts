import { expect } from 'bun:test';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 98 (note columns on modelCalls): a usage row written before it keeps everything it had
 * and reads as a call shown no note; one written after it holds note ids; the down drops the new
 * columns and keeps the row.
 */

let userId = 0;

const step: Step = {
  seed: async (db) => {
    userId = await newUser(db);
    await db.rows(
      `INSERT INTO "modelCalls" ("purpose", "userId", "model", "outcome", "timeoutMs", "latencyMs",
         "ruleCount", "pickedRuleIds")
       VALUES ('relevance', $1, 'm', 'ok', 2500, 1200, 3, '{4,5}')`,
      [userId],
    );
  },

  afterUp: async function highMigrationRewritesOrLosesUsageRowsOrGivesNoteCountOtherThanZero(db) {
    expect(
      await db.one(
        `SELECT "ruleCount", "pickedRuleIds", "noteCount", "pickedNoteIds", "injectedNoteIds"
           FROM "modelCalls" WHERE "userId" = $1`,
        [userId],
      ),
    ).toEqual({
      ruleCount: 3,
      pickedRuleIds: [4, 5],
      noteCount: 0,
      pickedNoteIds: [],
      injectedNoteIds: [],
    });
    await db.probe(async function highNegativeNoteCountStored(q) {
      expect(
        await q.refusal(
          `INSERT INTO "modelCalls" ("purpose", "userId", "model", "outcome", "timeoutMs",
             "latencyMs", "ruleCount", "noteCount")
           VALUES ('relevance', $1, 'm', 'ok', 2500, 1200, 0, -1)`,
          [userId],
        ),
      ).not.toBeNull();
    });
  },

  afterDown: async function highDownFailsOrTakesUsageRowWithColumns(db) {
    expect(
      await db.rows(`SELECT "ruleCount", "pickedRuleIds" FROM "modelCalls" WHERE "userId" = $1`, [
        userId,
      ]),
    ).toEqual([{ ruleCount: 3, pickedRuleIds: [4, 5] }]);
    expect(
      await db.rows(
        `SELECT column_name FROM information_schema.columns
          WHERE table_name = 'modelCalls' AND column_name LIKE '%NoteIds'`,
      ),
    ).toEqual([]);
  },
};

export default step;
