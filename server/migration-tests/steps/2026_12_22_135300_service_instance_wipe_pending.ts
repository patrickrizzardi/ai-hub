import { expect } from 'bun:test';
import { newProject, newUser } from '../seeds';
import type { Db } from '../db';
import type { Step } from '../step';

const fixture = { instance: 0 };

const columnCount = async (db: Db): Promise<number> =>
  db.count(
    `SELECT count(*)::int AS "n" FROM information_schema.columns
      WHERE table_name = 'serviceInstances' AND column_name = 'wipePending'`,
  );

const step: Step = {
  seed: async (db) => {
    const owner = await newUser(db, 'wipe pending owner');
    const project = await newProject(db, owner);
    fixture.instance = await db.id(
      `INSERT INTO "serviceInstances" ("service", "version", "port", "projectId")
       VALUES ('postgres', '18', 20999, $1)`,
      [project],
    );
  },

  afterUp: async (db) => {
    expect(await columnCount(db)).toBe(1);
    expect(
      await db.rows(`SELECT "wipePending" FROM "serviceInstances" WHERE "id" = $1`, [
        fixture.instance,
      ]),
    ).toEqual([{ wipePending: false }]);
  },

  afterDown: async (db) => {
    expect(await columnCount(db)).toBe(0);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "serviceInstances" WHERE "id" = $1`, [
        fixture.instance,
      ]),
    ).toBe(1);
  },
};

export default step;
