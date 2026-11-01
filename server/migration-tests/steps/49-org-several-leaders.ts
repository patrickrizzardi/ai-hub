import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newSeat, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 49 (several leaders per seat), over two users' charts, one with a delegate line and two
 * consult lines. High tier also for the keys that keep one user's line off another's seat.
 */

const MIGRATION = '49-org-several-leaders';
const fixture = { owner: 0, stranger: 0, software: 0, game: 0, tester: 0, peer: 0, theirs: 0 };
let before: Array<Array<unknown>> = [];
let several: Array<Array<unknown>> = [];

const insertLine = async (
  q: Queries,
  [userId, fromSeatId, toSeatId]: [userId: number, fromSeatId: number, toSeatId: number],
): Promise<string | null> =>
  q.refusal(
    `INSERT INTO "orgLines" ("userId", "fromSeatId", "toSeatId", "kind") VALUES ($1, $2, $3, 'delegate')`,
    [userId, fromSeatId, toSeatId],
  );

const lines = async (q: Queries): Promise<Array<Array<unknown>>> =>
  (
    await q.rows(
      `SELECT "userId", "fromSeatId", "toSeatId", "kind", "backBrief", "closingChecklist"
       FROM "orgLines" WHERE "userId" = ANY($1) ORDER BY "id"`,
      [[fixture.owner, fixture.stranger]],
    )
  ).map((row) => Object.values(row));

const indexes = async (q: Queries): Promise<Array<unknown>> =>
  (
    await q.rows(
      `SELECT "indexname" FROM "pg_indexes" WHERE "tablename" = 'orgLines' AND "indexname" IN
         ('orgLines_one_parent', 'orgLines_toSeatId') ORDER BY "indexname"`,
    )
  ).map((row) => row['indexname']);

const errorOf = async (work: Promise<unknown>): Promise<string | null> =>
  work.then(
    () => null,
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );

const secondLeader = (): [number, number, number] => [fixture.owner, fixture.game, fixture.tester];

const step: Step = {
  // The point of the migration: a seat may have several leaders.
  declares: {
    indexes: { 'orgLines.orgLines_one_parent': 'allowed one delegate line per seat' },
  },
  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.stranger = await newUser(db, 'stranger');
    [fixture.software] = await newSeat(db, fixture.owner, 'SoftwareLead');
    [fixture.game] = await newSeat(db, fixture.owner, 'GameLead');
    [fixture.tester] = await newSeat(db, fixture.owner, 'Tester');
    [fixture.peer] = await newSeat(db, fixture.owner, 'Peer');
    [fixture.theirs] = await newSeat(db, fixture.stranger, 'Theirs');
    await db.rows(
      `INSERT INTO "orgLines" ("userId", "fromSeatId", "toSeatId", "kind", "backBrief", "closingChecklist")
       VALUES ($1, $2, $3, 'delegate', true, false), ($1, $3, $4, 'consult', false, true),
              ($1, $4, $3, 'consult', false, true)`,
      [fixture.owner, fixture.software, fixture.tester, fixture.peer],
    );
    before = await lines(db);
    expect(await indexes(db)).toEqual(['orgLines_one_parent', 'orgLines_toSeatId']);
    expect(await insertLine(db, secondLeader())).toBe('orgLines_one_parent');
  },

  // Bug caught: the up touching an existing line; the one-leader index left in place (a second
  // leader refused) or the plain toSeatId index dropped with it; the same line twice let in once
  // the index is gone; or a line under one user to another user's seat.
  afterUp: async (db) => {
    expect(await lines(db)).toEqual(before);
    expect(await indexes(db)).toEqual(['orgLines_toSeatId']);
    // the second leader stays: the reverse pass shows the down refusing it
    expect(await insertLine(db, secondLeader())).toBeNull();
    expect(await insertLine(db, secondLeader())).toBe('orgLines_ends_kind_key');
    expect(await insertLine(db, [fixture.stranger, fixture.theirs, fixture.tester])).toBe(
      'orgLines_to_fkey',
    );
    expect(await insertLine(db, [fixture.owner, fixture.software, fixture.theirs])).toBe(
      'orgLines_to_fkey',
    );
  },

  // Bug caught: a down that drops a line or picks a leader on its own, or that does not refuse with
  // the count while a seat has two leaders.
  beforeDown: async (db) => {
    several = await lines(db);
    expect(await errorOf(db.migrate(MIGRATION, 'down'))).toBe(
      'Cannot roll back migration 49: 1 seat has several leaders (more than one delegate line in). ' +
        'Remove the extra delegate lines first, so each seat has one leader at most, then roll back again, and only then deploy the older code.',
    );
    expect(await lines(db)).toEqual(several);
    expect(await indexes(db)).toEqual(['orgLines_toSeatId']);
    // the owner removes the extra leader, as the refusal asks, so the down can run
    await db.rows(
      `DELETE FROM "orgLines" WHERE "fromSeatId" = $1 AND "toSeatId" = $2 AND "kind" = 'delegate'`,
      [fixture.game, fixture.tester],
    );
  },

  // Bug caught: a down that fails on one-leader data, or does not bring the one-leader rule back.
  afterDown: async (db) => {
    expect(await lines(db)).toEqual(before);
    expect(await indexes(db)).toEqual(['orgLines_one_parent', 'orgLines_toSeatId']);
    expect(await insertLine(db, secondLeader())).toBe('orgLines_one_parent');
  },
};

export default step;
