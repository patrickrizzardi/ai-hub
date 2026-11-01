import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 33 (sessionRequests, and the cacheMissTokens setting), over a session.
 */

let sessionId = '';
const runId = crypto.randomUUID();

const requestRefused = async (
  q: Queries,
  index: number,
  missExpected: string | null = null,
): Promise<boolean> =>
  q.refused(
    `INSERT INTO "sessionRequests" ("sessionId", "runId", "requestIndex", "model", "inputTokens",
       "outputTokens", "cacheReadTokens", "cacheCreationTokens", "missExpected")
     VALUES ($1, $2, $3, 'claude-sonnet-5-5', 3, 40, 4029, 127, $4)`,
    [sessionId, runId, index, missExpected],
  );

const step: Step = {
  seed: async (db) => {
    const userId = await newUser(db, 'r');
    sessionId = await newSession(db, { accountId: await newAccount(db, userId), userId });
  },

  // Bug caught: a request recorded twice under one run and index, a verdict outside the known
  // reasons, rows outliving their session, or a setting stored before the owner set one.
  afterUp: async (db) => {
    expect(await db.rows(`SELECT "cacheMissTokens" FROM "hubSettings"`)).toEqual([
      { cacheMissTokens: null },
    ]);
    await db.probe(async (q) => {
      expect(await requestRefused(q, 0, 'firstRequest')).toBe(false);
      expect(await requestRefused(q, 1)).toBe(false);
      expect(await requestRefused(q, 1)).toBe(true);
      expect(await requestRefused(q, 2, 'somethingElse')).toBe(true);
      expect(
        await q.rows(
          `SELECT "missAlarm", "missTokens" FROM "sessionRequests" WHERE "sessionId" = $1`,
          [sessionId],
        ),
      ).toEqual([
        { missAlarm: false, missTokens: null },
        { missAlarm: false, missTokens: null },
      ]);
      await q.rows(`DELETE FROM "sessions" WHERE "id" = $1`, [sessionId]);
      expect(
        await q.count(`SELECT count(*)::int AS "n" FROM "sessionRequests" WHERE "sessionId" = $1`, [
          sessionId,
        ]),
      ).toBe(0);
    });
  },

  // Bug caught: a rollback that leaves the table or the column behind.
  afterDown: async (db) => {
    expect(await db.rows(`SELECT to_regclass('"sessionRequests"') AS "t"`)).toEqual([{ t: null }]);
    expect(
      await db.rows(`SELECT "column_name" FROM "information_schema"."columns"
                     WHERE "table_name" = 'hubSettings' AND "column_name" = 'cacheMissTokens'`),
    ).toEqual([]);
  },
};

export default step;
