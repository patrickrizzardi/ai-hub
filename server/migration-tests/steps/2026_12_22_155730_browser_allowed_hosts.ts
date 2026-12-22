import { expect } from 'bun:test';
import { newProject, newUser } from '../seeds';
import type { Db } from '../db';
import type { Step } from '../step';

const fixture = { owner: 0, project: 0 };

const tableCount = async (db: Db): Promise<number> =>
  db.count(
    `SELECT count(*)::int AS "n" FROM information_schema.tables WHERE table_name = 'browserAllowedHosts'`,
  );

const insertHost = `INSERT INTO "browserAllowedHosts" ("projectId", "userId", "host") VALUES ($1, $2, $3)`;

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newUser(db, 'browser hosts owner');
    fixture.project = await newProject(db, fixture.owner, 'browser hosts');
  },

  afterUp: async (db) => {
    expect(await tableCount(db)).toBe(1);
    await db.rows(insertHost, [fixture.project, fixture.owner, 'dev.example.com']);
    expect(await db.refused(insertHost, [fixture.project, fixture.owner, 'dev.example.com'])).toBe(
      true,
    );
    expect(
      await db.refused(insertHost, [fixture.project, fixture.owner, 'Upper.example.com']),
    ).toBe(true);
    const stranger = await newUser(db, 'browser hosts stranger');
    expect(await db.refused(insertHost, [fixture.project, stranger, 'x.example.com'])).toBe(true);
  },

  afterDown: async (db) => {
    expect(await tableCount(db)).toBe(0);
  },
};

export default step;
