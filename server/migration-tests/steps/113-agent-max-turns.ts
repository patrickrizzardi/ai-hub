import { expect } from 'bun:test';
import { newAgent, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 113 (agents.maxTurns), over an agent from before it. High tier (migration; the column
 * bounds how long a run may go on): the bound lives in the database as well as the validator.
 */

const fixture = { agent: 0 };

const step: Step = {
  seed: async (db) => {
    fixture.agent = await newAgent(db, await newUser(db, 'owner'), 'old');
  },

  // Bug caught: a default that gives an old agent a cap (so it no longer runs with the default of
  // 50), or a check that lets an unbounded or zero cap in, or refuses the ends 1 and 200.
  afterUp: async (db) => {
    expect(
      await db.rows(`SELECT "maxTurns" FROM "agents" WHERE "id" = $1`, [fixture.agent]),
    ).toEqual([{ maxTurns: null }]);
    await db.probe(async (queries) => {
      const set = async (value: number | null): Promise<string | null> =>
        queries.refusal(`UPDATE "agents" SET "maxTurns" = $1 WHERE "id" = $2`, [
          value,
          fixture.agent,
        ]);
      expect(await set(0)).toBe('agents_maxTurns_check');
      expect(await set(201)).toBe('agents_maxTurns_check');
      expect(await set(-1)).toBe('agents_maxTurns_check');
      expect(await set(1)).toBeNull();
      expect(await set(200)).toBeNull();
      expect(await set(null)).toBeNull();
    });
  },

  // Bug caught: a rollback that leaves the column or its check behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE table_name = 'agents' AND column_name = 'maxTurns'`,
      ),
    ).toBe(0);
  },
};

export default step;
