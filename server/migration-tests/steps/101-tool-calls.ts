import { expect } from 'bun:test';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 101 (toolCalls: each tool call of a session's main conversation, for the Usage page's
 * Tools tab), over a session and a run from before it. High tier (migration; data integrity): the
 * key is what keeps a call from being written twice by the run's capture and the backfill, the
 * checks keep a duration the figures can add and a label the page can show, and the foreign keys
 * decide what a session's or a run's delete does to its calls. A pure add: no row is lost or
 * rewritten, which the chain's judgement of the up shows with no declaration here.
 */

const fixture = { session: '', runId: '', userId: 0 };

const CALL = `INSERT INTO "toolCalls" ("sessionId", "runId", "toolUseId", "name", "label", "startedAt",
    "durationMs", "isError", "bashGroup", "testKey")
  VALUES ($1, $2, $3, $4, $5, now(), $6, false, $7, $8)`;

const step: Step = {
  seed: async (db) => {
    const userId = await newUser(db, 'tool-calls');
    fixture.userId = userId;
    fixture.session = await newSession(db, { accountId: await newAccount(db, userId), userId });
    fixture.runId = crypto.randomUUID();
    await db.rows(
      `INSERT INTO "runs" ("runId", "sessionId", "userId", "startedAt") VALUES ($1, $2, $3, now())`,
      [fixture.runId, fixture.session, userId],
    );
  },

  // Bug caught: history invented at migrate time (the backfill is a script, run by hand); a call
  // written twice for a session; a negative duration, a label past 120 characters, a Bash column
  // on another tool, or a call of no session let in; a run's delete taking its calls (or refused);
  // a session's delete leaving them, or refused when its calls still name one of its runs, which
  // the same delete removes by its own cascade (the calls' SET NULL racing their delete).
  afterUp: async (db) => {
    expect(await db.count('SELECT count(*)::int AS "n" FROM "toolCalls"')).toBe(0);
    const { session, runId } = fixture;
    await db.probe(async (q) => {
      expect(await q.refusal(CALL, [session, runId, 't1', 'Bash', 'ls', 5, 'ls', null])).toBeNull();
      expect(await q.refusal(CALL, [session, null, 't1', 'Read', 'Read a', 1, null, null])).toBe(
        'toolCalls_session_toolUse_key',
      );
      expect(await q.refusal(CALL, [session, null, 't2', 'Bash', 'ls', -1, 'ls', null])).toBe(
        'toolCalls_durationMs_check',
      );
      expect(
        await q.refusal(CALL, [session, null, 't3', 'Bash', 'x'.repeat(121), 1, 'x', null]),
      ).toBe('toolCalls_label_check');
      expect(await q.refusal(CALL, [session, null, 't4', 'Read', 'Read a', 1, 'Read', null])).toBe(
        'toolCalls_bash_check',
      );
      expect(
        await q.refusal(CALL, [crypto.randomUUID(), null, 't5', 'Read', 'Read a', 1, null, null]),
      ).toBe('toolCalls_sessionId_fkey');
      await q.rows(`DELETE FROM "runs" WHERE "runId" = $1`, [runId]);
      expect(
        await q.count(`SELECT count(*)::int AS "n" FROM "toolCalls" WHERE "runId" IS NULL`),
      ).toBe(1);
      const second = crypto.randomUUID();
      await q.rows(
        `INSERT INTO "runs" ("runId", "sessionId", "userId", "startedAt") VALUES ($1, $2, $3, now())`,
        [second, session, fixture.userId],
      );
      expect(
        await q.refusal(CALL, [session, second, 't6', 'Read', 'Read a', 1, null, null]),
      ).toBeNull();
      await q.rows(`DELETE FROM "sessions" WHERE "id" = $1`, [session]);
      expect(await q.count('SELECT count(*)::int AS "n" FROM "toolCalls"')).toBe(0);
      expect(
        await q.count(`SELECT count(*)::int AS "n" FROM "runs" WHERE "sessionId" = $1`, [session]),
      ).toBe(0);
    });
  },

  // Bug caught: a rollback that leaves the table behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.tables WHERE table_name = 'toolCalls'`,
      ),
    ).toBe(0);
  },
};

export default step;
