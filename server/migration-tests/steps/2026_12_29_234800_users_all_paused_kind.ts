import { expect } from 'bun:test';
import { newUser } from '../seeds';
import type { Step } from '../step';

const fixture = { held: 0, free: 0 };

const kindOf = `SELECT "allPausedKind" FROM "users" WHERE "id" = $1`;

const step: Step = {
  seed: async (db) => {
    fixture.held = await newUser(db, 'held-before');
    fixture.free = await newUser(db, 'free-before');
    await db.rows(`UPDATE "users" SET "allPausedAt" = now() WHERE "id" = $1`, [fixture.held]);
  },

  afterUp: async (db) => {
    expect(await db.one(kindOf, [fixture.held])).toEqual({ allPausedKind: null });
    expect(await db.one(kindOf, [fixture.free])).toEqual({ allPausedKind: null });
    await db.probe(async (queries) => {
      expect(
        await queries.refusal(`UPDATE "users" SET "allPausedKind" = 'pause' WHERE "id" = $1`, [
          fixture.held,
        ]),
      ).toBeNull();
      expect(
        await queries.refusal(`UPDATE "users" SET "allPausedKind" = 'kill' WHERE "id" = $1`, [
          fixture.held,
        ]),
      ).toBe('users_allPausedKind_check');
      expect(
        await queries.refusal(`UPDATE "users" SET "allPausedKind" = 'stop' WHERE "id" = $1`, [
          fixture.free,
        ]),
      ).toBe('users_allPausedKind_needs_hold');
    });
  },

  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
          WHERE "table_name" = 'users' AND "column_name" = 'allPausedKind'`,
      ),
    ).toBe(0);
    expect(
      (await db.one(`SELECT "allPausedAt" FROM "users" WHERE "id" = $1`, [fixture.held]))[
        'allPausedAt'
      ],
    ).toBeInstanceOf(Date);
  },
};

export default step;
