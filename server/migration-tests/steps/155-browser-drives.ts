import { expect } from 'bun:test';
import type { Db, Queries } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

const fixture = { user: 0, session: '', artifact: '' };

const insertDrive = async (
  q: Queries,
  fields: {
    status?: string;
    endedAt?: string | null;
    prNumber?: number | null;
    prHeadSha?: string | null;
    routes?: string;
    artifactId?: string | null;
  },
): Promise<string | null> =>
  q.refusal(
    `INSERT INTO "browserDrives" ("userId", "sessionId", "prNumber", "prHeadSha", "status", "endedAt", "routes", "artifactId")
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
    [
      fixture.user,
      fixture.session,
      fields.prNumber ?? null,
      fields.prHeadSha ?? null,
      fields.status ?? 'open',
      fields.endedAt ?? null,
      fields.routes ?? '[]',
      fields.artifactId ?? null,
    ],
  );

const step: Step = {
  seed: async (db: Db) => {
    fixture.user = await newUser(db, 'drives');
    const account = await newAccount(db, fixture.user);
    fixture.session = await newSession(db, { accountId: account, userId: fixture.user });
    fixture.artifact = crypto.randomUUID();
    await db.rows(
      `INSERT INTO "artifacts" ("id", "userId", "title", "latestVersion") VALUES ($1, $2, 'drive proof', 1)`,
      [fixture.artifact, fixture.user],
    );
    await db.rows(
      `INSERT INTO "artifactVersions" ("artifactId", "version", "userId") VALUES ($1, 1, $2)`,
      [fixture.artifact, fixture.user],
    );
  },

  // Medium: a log that accepts a status outside the four, an open drive with an end time (or a
  // closed one without), a malformed SHA or routes that are not a list, or that keeps pointing at a
  // proof artifact (or a session) that was deleted.
  afterUp: async (db: Db) => {
    await db.probe(async (q) => {
      expect(await insertDrive(q, { prNumber: 4, prHeadSha: 'abc1234' })).toBeNull();
      expect(
        await insertDrive(q, {
          status: 'finished',
          endedAt: '2026-01-01T00:00:00Z',
          routes: '[{"route":"/","at":"2026-01-01T00:00:00Z"}]',
          artifactId: fixture.artifact,
        }),
      ).toBeNull();
      expect(await insertDrive(q, { status: 'paused', endedAt: '2026-01-01T00:00:00Z' })).toBe(
        'browserDrives_status_check',
      );
      expect(await insertDrive(q, { status: 'open', endedAt: '2026-01-01T00:00:00Z' })).toBe(
        'browserDrives_open_check',
      );
      expect(await insertDrive(q, { status: 'finished' })).toBe('browserDrives_open_check');
      expect(await insertDrive(q, { prHeadSha: 'NOPE' })).toBe('browserDrives_prHeadSha_check');
      expect(await insertDrive(q, { prNumber: 0 })).toBe('browserDrives_prNumber_check');
      expect(await insertDrive(q, { routes: '{}' })).toBe('browserDrives_routes_check');

      await q.rows(`DELETE FROM "artifacts" WHERE "id" = $1`, [fixture.artifact]);
      expect(
        await q.count(
          `SELECT count(*)::int AS "n" FROM "browserDrives" WHERE "artifactId" IS NOT NULL`,
        ),
      ).toBe(0);
      expect(
        await q.count(`SELECT count(*)::int AS "n" FROM "browserDrives" WHERE "userId" = $1`, [
          fixture.user,
        ]),
      ).toBeGreaterThanOrEqual(2);
    });
  },

  // Bug caught: a down that leaves the table behind.
  afterDown: async (db: Db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.tables WHERE table_name = 'browserDrives'`,
      ),
    ).toBe(0);
  },
};

export default step;
