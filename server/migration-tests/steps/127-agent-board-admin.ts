import { expect } from 'bun:test';
import { newAgent, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 127 (agents.boardAdmin). High tier (migration; the column decides who may assign and
 * edit any card): an agent that existed before it is not a board admin, the flag is stored as
 * written and refuses a NULL, and the down drops the column.
 */

const fixture = { agent: 0 };

const step: Step = {
  seed: async (db) => {
    fixture.agent = await newAgent(db, await newUser(db, 'board-admin'), 'old');
  },

  // Bug caught: a default of true (every old agent gains the power to assign and edit any card), or
  // a column that accepts NULL.
  afterUp: async (db) => {
    expect(
      await db.rows(`SELECT "boardAdmin" FROM "agents" WHERE "id" = $1`, [fixture.agent]),
    ).toEqual([{ boardAdmin: false }]);
    await db.probe(async (q) => {
      expect(
        await q.refusal(`UPDATE "agents" SET "boardAdmin" = NULL WHERE "id" = $1`, [fixture.agent]),
      ).not.toBeNull();
      expect(
        await q.refusal(`UPDATE "agents" SET "boardAdmin" = true WHERE "id" = $1`, [fixture.agent]),
      ).toBeNull();
    });
  },

  // Bug caught: a rollback that leaves the column behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE table_name = 'agents' AND column_name = 'boardAdmin'`,
      ),
    ).toBe(0);
  },
};

export default step;
