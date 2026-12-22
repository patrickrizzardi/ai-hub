import { expect } from 'bun:test';
import type { Db } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

const fixture = { user: 0, session: '' };

const insertOldDrive = async (db: Db, status: string, endReason: string | null): Promise<void> => {
  await db.rows(
    `INSERT INTO "browserDrives" ("userId", "sessionId", "status", "endReason", "endedAt")
     VALUES ($1, $2, $3, $4, $5)`,
    [fixture.user, fixture.session, status, endReason, status === 'open' ? null : new Date()],
  );
};

const kindsByEndReason = async (db: Db): Promise<Array<string>> =>
  (
    await db.rows(
      `SELECT coalesce("endReason", 'open') || ':' || "kind" AS "label" FROM "browserDrives"
        WHERE "userId" = $1 ORDER BY "label"`,
      [fixture.user],
    )
  ).map((row) => String(row['label']));

const step: Step = {
  seed: async (db: Db) => {
    fixture.user = await newUser(db, 'drive-kind');
    fixture.session = await newSession(db, {
      accountId: await newAccount(db, fixture.user),
      userId: fixture.user,
    });
    await insertOldDrive(db, 'finished', 'scriptFinished');
    await insertOldDrive(db, 'finished', 'runEnded');
    await insertOldDrive(db, 'failed', 'scriptFailed');
    await insertOldDrive(db, 'open', null);
  },

  afterUp: async (db: Db) => {
    expect(await kindsByEndReason(db)).toEqual([
      'open:manual',
      'runEnded:manual',
      'scriptFailed:manual',
      'scriptFinished:script',
    ]);
    await db.probe(async (q) => {
      expect(
        await q.refusal(
          `INSERT INTO "browserDrives" ("userId", "sessionId", "kind") VALUES ($1, $2, 'typed')`,
          [fixture.user, fixture.session],
        ),
      ).toBe('browserDrives_kind_check');
      expect(
        await q.refusal(`INSERT INTO "browserDrives" ("userId", "sessionId") VALUES ($1, $2)`, [
          fixture.user,
          fixture.session,
        ]),
      ).not.toBeNull();
    });
  },

  afterDown: async (db: Db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE table_name = 'browserDrives' AND column_name = 'kind'`,
      ),
    ).toBe(0);
  },
};

export default step;
