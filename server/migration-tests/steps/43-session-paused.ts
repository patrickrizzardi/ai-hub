import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 43 (sessions.paused), over a session written before it, read through the session
 * view's own code once every migration is up.
 */

const MIGRATION = '43-session-paused';
const fixture = { owner: 0, accountId: 0, before: '', after: '' };

const pausedColumn = async (q: Queries): Promise<Array<unknown>> =>
  q.rows(
    `SELECT "is_nullable", "column_default" FROM "information_schema"."columns"
     WHERE "table_name" = 'sessions' AND "column_name" = 'paused'`,
  );

const ownSessions = async (q: Queries): Promise<number> =>
  q.count(`SELECT count(*)::int AS "n" FROM "sessions" WHERE "userId" = $1`, [fixture.owner]);

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.accountId = await newAccount(db, fixture.owner);
    // a session row as every insert wrote it before this migration, naming no pause
    fixture.before = await newSession(db, { accountId: fixture.accountId, userId: fixture.owner });
  },

  // Bug caught: a column that is nullable or has no default, so a session from before it, or one
  // written by an insert that names no pause, reads as paused or fails to read.
  afterUp: async (db) => {
    expect(await pausedColumn(db)).toEqual([{ is_nullable: 'NO', column_default: 'false' }]);
  },

  // Bug caught: a stored pause the view does not show, or the raw flag in the view.
  atLatest: async (db) => {
    const sessions = await import('../../modules/sessions/sessions');
    fixture.after = await newSession(db, { accountId: fixture.accountId, userId: fixture.owner });
    await db.rows(`UPDATE "sessions" SET "paused" = true WHERE "id" = $1`, [fixture.after]);
    const pauses: Array<unknown> = [];
    for (const id of [fixture.before, fixture.after]) {
      const view = await sessions.findSession(fixture.owner, id);
      pauses.push([view.pause, 'paused' in view]);
    }
    expect(pauses).toEqual([
      ['none', false],
      ['paused', false],
    ]);
  },

  // Bug caught: a rollback that leaves the column or loses a session, or an up after it that brings
  // a pause back.
  afterDown: async (db) => {
    expect(await pausedColumn(db)).toEqual([]);
    expect(await ownSessions(db)).toBe(2);
    await db.probe(async (q) => {
      await q.migrate(MIGRATION, 'up');
      expect(
        await q.rows(`SELECT "paused" FROM "sessions" WHERE "userId" = $1`, [fixture.owner]),
      ).toEqual([{ paused: false }, { paused: false }]);
    });
  },
};

export default step;
