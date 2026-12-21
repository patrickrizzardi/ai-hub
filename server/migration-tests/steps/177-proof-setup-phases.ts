import { expect } from 'bun:test';
import type { Db } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

const fixture = { session: '', drive: '' };

const MEASURED = `INSERT INTO "proofSetupPhases" ("sessionId", "driveId", "phase", "toolUseId", "durationMs")
  VALUES ($1, $2, $3, $4, $5)`;
const NOT_MEASURED = `INSERT INTO "proofSetupPhases" ("sessionId", "driveId", "phase", "reason")
  VALUES ($1, $2, $3, $4)`;

const step: Step = {
  seed: async (db: Db) => {
    const userId = await newUser(db, 'proof-setup');
    fixture.session = await newSession(db, { accountId: await newAccount(db, userId), userId });
    fixture.drive = crypto.randomUUID();
    await db.rows(`INSERT INTO "browserDrives" ("id", "userId", "sessionId") VALUES ($1, $2, $3)`, [
      fixture.drive,
      userId,
      fixture.session,
    ]);
  },

  afterUp: async (db: Db) => {
    expect(await db.count('SELECT count(*)::int AS "n" FROM "proofSetupPhases"')).toBe(0);
    const { session, drive } = fixture;
    await db.probe(async (q) => {
      expect(await q.refusal(MEASURED, [session, null, 'seed', 't1', 40])).toBeNull();
      expect(await q.refusal(MEASURED, [session, drive, 'seed', 't1', 40])).toBe(
        'proofSetupPhases_session_toolUse_key',
      );
      expect(await q.refusal(MEASURED, [session, drive, 'coding', 't2', 40])).toBe(
        'proofSetupPhases_phase_check',
      );
      expect(await q.refusal(MEASURED, [session, drive, 'seed', 't3', -1])).toBe(
        'proofSetupPhases_durationMs_check',
      );
      expect(
        await q.refusal(NOT_MEASURED, [session, drive, 'server_start', 'no marked call']),
      ).toBeNull();
      expect(await q.refusal(NOT_MEASURED, [session, drive, 'server_start', 'again'])).toBe(
        'proofSetupPhases_notMeasured_key',
      );
      expect(await q.refusal(NOT_MEASURED, [session, null, 'seed', 'no drive'])).toBe(
        'proofSetupPhases_notMeasured_drive_check',
      );
      expect(await q.refusal(NOT_MEASURED, [session, drive, 'seed', null])).toBe(
        'proofSetupPhases_reason_check',
      );
      await q.rows(`DELETE FROM "browserDrives" WHERE "id" = $1`, [drive]);
      expect(
        await q.count(
          `SELECT count(*)::int AS "n" FROM "proofSetupPhases" WHERE "driveId" IS NOT NULL`,
        ),
      ).toBe(0);
      expect(
        await q.count(
          `SELECT count(*)::int AS "n" FROM "proofSetupPhases" WHERE "sessionId" = $1`,
          [session],
        ),
      ).toBe(1);
    });
  },

  afterDown: async (db: Db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.tables WHERE table_name = 'proofSetupPhases'`,
      ),
    ).toBe(0);
  },
};

export default step;
