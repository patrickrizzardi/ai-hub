import { expect } from 'bun:test';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 119 (sessions.pausedBy, the root of the pause cascade that holds a session). High tier
 * (migration; it decides which sessions a resume wakes): a session from before it, paused or not,
 * has no marker, so it reads as paused on its own; the marker is stored and read back; and the down
 * drops the column and leaves the paused flag alone.
 */

const fixture = { user: 0, pausedBefore: '', runningBefore: '', root: '' };

const markerOf = `SELECT "paused", "pausedBy" FROM "sessions" WHERE "id" = $1`;

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'paused-by');
    const account = await newAccount(db, fixture.user);
    fixture.pausedBefore = await newSession(db, { accountId: account, userId: fixture.user });
    fixture.runningBefore = await newSession(db, { accountId: account, userId: fixture.user });
    fixture.root = await newSession(db, { accountId: account, userId: fixture.user });
    await db.rows(`UPDATE "sessions" SET "paused" = true WHERE "id" = $1`, [fixture.pausedBefore]);
  },

  afterUp: async function highExistingPausedSessionGivenRootOrMarkerNotStoredAsWritten(db) {
    expect(await db.one(markerOf, [fixture.pausedBefore])).toEqual({
      paused: true,
      pausedBy: null,
    });
    expect(await db.one(markerOf, [fixture.runningBefore])).toEqual({
      paused: false,
      pausedBy: null,
    });
    await db.probe(async (queries) => {
      await queries.rows(`UPDATE "sessions" SET "paused" = true, "pausedBy" = $2 WHERE "id" = $1`, [
        fixture.runningBefore,
        fixture.root,
      ]);
      expect(await queries.one(markerOf, [fixture.runningBefore])).toEqual({
        paused: true,
        pausedBy: fixture.root,
      });
    });
  },

  afterDown: async function highDownChangesPausedFlagWithColumn(db) {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
          WHERE "table_name" = 'sessions' AND "column_name" = 'pausedBy'`,
      ),
    ).toBe(0);
    expect(
      await db.one(`SELECT "paused" FROM "sessions" WHERE "id" = $1`, [fixture.pausedBefore]),
    ).toEqual({ paused: true });
  },
};

export default step;
