import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 44 (sessions.handedOver), over a session and one it dispatched, read through the
 * session view's own code once every migration is up.
 */

const MIGRATION = '44-session-handed-over';
const fixture = { owner: 0, accountId: 0, parent: '', child: '', handed: '' };

// A session row as every insert wrote it before this migration, naming no hand-over.
const insertSession = async (q: Queries, parentSessionId: string | null): Promise<string> => {
  const id = crypto.randomUUID();
  await q.rows(
    `INSERT INTO "sessions" ("id", "accountId", "userId", "parentSessionId", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, now(), now())`,
    [id, fixture.accountId, fixture.owner, parentSessionId],
  );
  return id;
};

const handedColumn = async (q: Queries): Promise<Array<unknown>> =>
  q.rows(
    `SELECT "is_nullable", "column_default" FROM "information_schema"."columns"
     WHERE "table_name" = 'sessions' AND "column_name" = 'handedOver'`,
  );

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.accountId = await newAccount(db, fixture.owner);
    fixture.parent = await insertSession(db, null);
    fixture.child = await insertSession(db, fixture.parent);
  },

  // Bug caught: a column that is nullable or has no default, so a session from before it, or one
  // written by an insert that names no hand-over, fails to read.
  afterUp: async (db) => {
    expect(await handedColumn(db)).toEqual([{ is_nullable: 'NO', column_default: 'false' }]);
  },

  // Bug caught: a dispatched session read as handed to its dispatcher, a stored hand-over the view
  // does not show, or the raw flag in the view.
  atLatest: async (db) => {
    const sessions = await import('../../modules/sessions/sessions');
    fixture.handed = await insertSession(db, fixture.parent);
    await db.rows(`UPDATE "sessions" SET "handedOver" = true WHERE "id" = $1`, [fixture.handed]);
    const handedTo: Array<unknown> = [];
    for (const id of [fixture.parent, fixture.child, fixture.handed]) {
      const view = await sessions.findSession(fixture.owner, id);
      handedTo.push([view.handedTo, 'handedOver' in view]);
    }
    expect(handedTo).toEqual([
      [null, false],
      [null, false],
      [fixture.parent, false],
    ]);
  },

  // Bug caught: a rollback that leaves the column or loses a session, or an up after it that brings
  // a hand-over back.
  afterDown: async (db) => {
    expect(await handedColumn(db)).toEqual([]);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "sessions" WHERE "userId" = $1`, [
        fixture.owner,
      ]),
    ).toBe(3);
    await db.probe(async (q) => {
      await q.migrate(MIGRATION, 'up');
      expect(
        await q.rows(`SELECT "handedOver" FROM "sessions" WHERE "userId" = $1`, [fixture.owner]),
      ).toEqual([{ handedOver: false }, { handedOver: false }, { handedOver: false }]);
    });
  },
};

export default step;
