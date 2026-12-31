import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 45 (sessions.noProject), over a session whose project was deleted (projectId null),
 * read through the session view's own code once every migration is up.
 */

const MIGRATION = '45-session-no-project';
const fixture = { owner: 0, accountId: 0, orphan: '', scratch: '' };

const noProjectColumn = async (q: Queries): Promise<Array<unknown>> =>
  q.rows(
    `SELECT "is_nullable", "column_default" FROM "information_schema"."columns"
     WHERE "table_name" = 'sessions' AND "column_name" = 'noProject'`,
  );

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.accountId = await newAccount(db, fixture.owner);
    // a session row as every insert wrote it before this migration: no project named, no flag
    fixture.orphan = await newSession(db, { accountId: fixture.accountId, userId: fixture.owner });
  },

  afterUp: async function highNoProjectColumnNullableOrWithoutDefault(db) {
    expect(await noProjectColumn(db)).toEqual([{ is_nullable: 'NO', column_default: 'false' }]);
  },

  atLatest: async function highDeletedProjectSessionReadAsNoProjectOrStoredFlagHidden(db) {
    const sessions = await import('../../modules/sessions/sessions');
    fixture.scratch = await newSession(db, { accountId: fixture.accountId, userId: fixture.owner });
    await db.rows(`UPDATE "sessions" SET "noProject" = true WHERE "id" = $1`, [fixture.scratch]);
    const flags: Array<unknown> = [];
    for (const id of [fixture.orphan, fixture.scratch]) {
      const view = await sessions.findSession(fixture.owner, id);
      flags.push([view.projectId, view.noProject]);
    }
    expect(flags).toEqual([
      [null, false],
      [null, true],
    ]);
  },

  afterDown: async function highRollbackLeavesColumnOrLosesSessionOrUpBringsFlagBack(db) {
    expect(await noProjectColumn(db)).toEqual([]);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "sessions" WHERE "userId" = $1`, [
        fixture.owner,
      ]),
    ).toBe(2);
    await db.probe(async (q) => {
      await q.migrate(MIGRATION, 'up');
      expect(
        await q.rows(`SELECT "noProject" FROM "sessions" WHERE "userId" = $1`, [fixture.owner]),
      ).toEqual([{ noProject: false }, { noProject: false }]);
    });
  },
};

export default step;
