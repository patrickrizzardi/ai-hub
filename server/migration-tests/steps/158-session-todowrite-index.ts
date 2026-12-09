import { expect } from 'bun:test';
import type { Db } from '../db';
import type { Step } from '../step';

const indexCount = async (db: Db): Promise<number> =>
  db.count(
    `SELECT count(*)::int AS "n" FROM "pg_indexes"
      WHERE "tablename" = 'sessionMessages' AND "indexname" = 'sessionMessages_todoWrite'`,
  );

const step: Step = {
  afterUp: async (db) => {
    expect(await indexCount(db)).toBe(1);
  },

  afterDown: async (db) => {
    expect(await indexCount(db)).toBe(0);
  },
};

export default step;
