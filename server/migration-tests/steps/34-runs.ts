import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 34 (runs), over two users and a session of the first.
 */

const fixture = { owner: 0, stranger: 0, sessionId: '' };

interface RunValues {
  runId?: string;
  userId?: number;
  endedAt?: string | null;
  outcome?: string | null;
  error?: string | null;
  reply?: string | null;
}

// A run row; true when the database refuses it.
const refused = async (q: Queries, values: RunValues = {}): Promise<boolean> =>
  q.refused(
    `INSERT INTO "runs" ("runId", "sessionId", "userId", "startedAt", "endedAt", "outcome",
       "error", "reply")
     VALUES ($1, $2, $3, now(), $4, $5, $6, $7)`,
    [
      values.runId ?? crypto.randomUUID(),
      fixture.sessionId,
      values.userId ?? fixture.owner,
      values.endedAt ?? null,
      values.outcome ?? null,
      values.error ?? null,
      values.reply ?? null,
    ],
  );

const closed = { endedAt: '2026-10-29T10:00:00Z', reply: '' };

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.stranger = await newUser(db, 'stranger');
    fixture.sessionId = await newSession(db, {
      accountId: await newAccount(db, fixture.owner),
      userId: fixture.owner,
    });
  },

  // Bug caught: a run recorded under another user than its session's, a run id used twice, an open
  // run that already carries an outcome or reply, a closed one with none, an error on a run that
  // did not fail, an outcome outside the five, a reply past the cap, or rows outliving their
  // session.
  afterUp: async (db) => {
    await db.probe(async (q) => {
      const runId = crypto.randomUUID();
      expect(await refused(q, { runId })).toBe(false);
      expect(await refused(q, { runId })).toBe(true);
      expect(await refused(q, { userId: fixture.stranger })).toBe(true);
      expect(await refused(q, { outcome: 'finished' })).toBe(true);
      expect(await refused(q, { reply: 'early' })).toBe(true);
      expect(await refused(q, { endedAt: closed.endedAt })).toBe(true);
      expect(await refused(q, { endedAt: closed.endedAt, outcome: 'finished' })).toBe(true);
      expect(await refused(q, { ...closed, outcome: 'finished' })).toBe(false);
      expect(await refused(q, { ...closed, outcome: 'failed', error: 'The run failed' })).toBe(
        false,
      );
      expect(await refused(q, { ...closed, outcome: 'stopped', error: 'no' })).toBe(true);
      expect(await refused(q, { ...closed, outcome: 'paused' })).toBe(true);
      expect(await refused(q, { ...closed, outcome: 'finished', reply: 'é'.repeat(32_000) })).toBe(
        false,
      );
      expect(await refused(q, { ...closed, outcome: 'finished', reply: 'x'.repeat(32_001) })).toBe(
        true,
      );
      expect(
        await q.rows(
          `SELECT "outcome", "replyTruncated" FROM "runs" WHERE "sessionId" = $1 ORDER BY "id"`,
          [fixture.sessionId],
        ),
      ).toEqual([
        { outcome: null, replyTruncated: false },
        { outcome: 'finished', replyTruncated: false },
        { outcome: 'failed', replyTruncated: false },
        { outcome: 'finished', replyTruncated: false },
      ]);
      await q.rows(`DELETE FROM "sessions" WHERE "id" = $1`, [fixture.sessionId]);
      expect(
        await q.count(`SELECT count(*)::int AS "n" FROM "runs" WHERE "sessionId" = $1`, [
          fixture.sessionId,
        ]),
      ).toBe(0);
    });
  },

  // Bug caught: a rollback that leaves the table behind.
  afterDown: async (db) => {
    expect(await db.rows(`SELECT to_regclass('"runs"') AS "t"`)).toEqual([{ t: null }]);
  },
};

export default step;
