import { expect } from 'bun:test';
import type { Db } from '../db';
import type { Step } from '../step';

const unmarked = async (db: Db): Promise<number> =>
  db.count(`SELECT count(*)::int AS "n" FROM "serviceAttachments" WHERE "provisioned" = false`);

const columnCount = async (db: Db): Promise<number> =>
  db.count(
    `SELECT count(*)::int AS "n" FROM information_schema.columns
      WHERE table_name = 'serviceAttachments' AND column_name = 'provisioned'`,
  );

let attachments = 0;

const step: Step = {
  afterUp: async (db) => {
    attachments = await db.count(`SELECT count(*)::int AS "n" FROM "serviceAttachments"`);
    expect(attachments).toBeGreaterThan(0);
    expect(await columnCount(db)).toBe(1);
    expect(await unmarked(db)).toBe(attachments);
  },

  afterDown: async (db) => {
    expect(await columnCount(db)).toBe(0);
    expect(await db.count(`SELECT count(*)::int AS "n" FROM "serviceAttachments"`)).toBe(
      attachments,
    );
  },
};

export default step;
