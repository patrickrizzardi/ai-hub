import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newSeat, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 131 (orgGroups, orgSeats.groupId), over two users' charts. High tier: a group name
 * rule and a key that keeps a seat out of another user's group, and a delete that must ungroup,
 * never delete, a seat. It changes no existing row, so it declares nothing.
 */

const MIGRATION = '131-org-groups';
const fixture = { owner: 0, stranger: 0, first: 0, second: 0, theirs: 0 };

const insertGroup = async (q: Queries, userId: number, name: string): Promise<string | null> =>
  q.refusal(`INSERT INTO "orgGroups" ("userId", "name") VALUES ($1, $2)`, [userId, name]);

const groupOf = async (q: Queries, userId: number, name: string): Promise<number> =>
  q.id(`INSERT INTO "orgGroups" ("userId", "name") VALUES ($1, $2)`, [userId, name]);

const putSeatIn = async (
  q: Queries,
  seatId: number,
  userId: number,
  groupId: number,
): Promise<string | null> =>
  q.refusal(`UPDATE "orgSeats" SET "groupId" = $1 WHERE "id" = $2 AND "userId" = $3`, [
    groupId,
    seatId,
    userId,
  ]);

const seatCount = async (q: Queries): Promise<number> =>
  q.count(`SELECT count(*)::int AS "n" FROM "orgSeats" WHERE "userId" = ANY($1)`, [
    [fixture.owner, fixture.stranger],
  ]);

const tableExists = async (q: Queries): Promise<unknown> =>
  (await q.one(`SELECT to_regclass('"orgGroups"') IS NOT NULL AS "exists"`))['exists'];

const columnExists = async (q: Queries): Promise<unknown> =>
  (
    await q.one(
      `SELECT EXISTS (SELECT 1 FROM information_schema.columns
         WHERE table_name = 'orgSeats' AND column_name = 'groupId') AS "exists"`,
    )
  )['exists'];

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.stranger = await newUser(db, 'stranger');
    [fixture.first] = await newSeat(db, fixture.owner, 'First');
    [fixture.second] = await newSeat(db, fixture.owner, 'Second');
    [fixture.theirs] = await newSeat(db, fixture.stranger, 'Theirs');
  },

  // Bug caught: the migration touching an existing seat; a name accepted empty, padded, too long,
  // or twice for one user ignoring case (or refused for another user); a seat accepted in another
  // user's group; deleting a group deleting its seats, or nulling the seat's userId, instead of
  // only its groupId.
  afterUp: async (db) => {
    expect(await seatCount(db)).toBe(3);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "orgSeats" WHERE "groupId" IS NOT NULL`),
    ).toBe(0);
    await db.probe(async (q) => {
      const { owner, stranger, first, second, theirs } = fixture;
      const software = await groupOf(q, owner, 'Software');
      expect(await insertGroup(q, owner, 'software')).toBe('orgGroups_userId_lowerName');
      expect(await insertGroup(q, stranger, 'software')).toBeNull();
      expect(await insertGroup(q, owner, '')).toBe('orgGroups_name_check');
      expect(await insertGroup(q, owner, ' padded')).toBe('orgGroups_name_check');
      expect(await insertGroup(q, owner, 'x'.repeat(61))).toBe('orgGroups_name_check');
      expect(await insertGroup(q, owner, 'x'.repeat(60))).toBeNull();

      expect(await putSeatIn(q, first, owner, software)).toBeNull();
      expect(await putSeatIn(q, second, owner, software)).toBeNull();
      expect(await putSeatIn(q, theirs, stranger, software)).toBe('orgSeats_group_fkey');

      await q.rows(`DELETE FROM "orgGroups" WHERE "id" = $1`, [software]);
      expect(await seatCount(q)).toBe(3);
      expect(
        (await q.rows(`SELECT "userId", "groupId" FROM "orgSeats" WHERE "id" = $1`, [first])).map(
          (row) => [Number(row['userId']), row['groupId']],
        ),
      ).toEqual([[owner, null]]);
    });
  },

  // Bug caught: the chart's read missing the groups or a seat's groupId, or a user's delete leaving
  // their groups behind.
  atLatest: async (db) => {
    const org = await import('../../modules/org/org');
    const chart = await org.findChart(fixture.owner);
    expect(chart.groups).toEqual([]);
    expect(chart.seats.map((seat) => [seat.id, seat.groupId])).toEqual([
      [fixture.first, null],
      [fixture.second, null],
    ]);
    const group = await groupOf(db, fixture.owner, 'Gaming');
    await db.rows(`UPDATE "orgSeats" SET "groupId" = $1 WHERE "id" = $2`, [group, fixture.second]);
    const grouped = await org.findChart(fixture.owner);
    expect(grouped.groups.map((row) => [row.id, row.name])).toEqual([[group, 'Gaming']]);
    expect(grouped.seats.map((seat) => seat.groupId)).toEqual([null, group]);
    await db.rows(`DELETE FROM "orgGroups" WHERE "id" = $1`, [group]);
  },

  // Bug caught: a rollback that drops more than the column and the table, or leaves either, or an
  // up after it that does not start with every seat ungrouped.
  afterDown: async (db) => {
    expect(await tableExists(db)).toBe(false);
    expect(await columnExists(db)).toBe(false);
    expect(await seatCount(db)).toBe(3);
    await db.probe(async (q) => {
      await q.migrate(MIGRATION, 'up');
      expect(await tableExists(q)).toBe(true);
      expect(await columnExists(q)).toBe(true);
      expect(await q.count(`SELECT count(*)::int AS "n" FROM "orgGroups"`)).toBe(0);
      expect(await seatCount(q)).toBe(3);
    });
  },
};

export default step;
