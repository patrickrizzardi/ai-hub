import { expect } from 'bun:test';
import { newAgent, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 114 (agents.continuePastContextLimit), over an agent from before it. High tier
 * (migration; the column decides whether a dispatch is refused): the two values live in the
 * database as well as the validator.
 */

const fixture = { agent: 0 };

const step: Step = {
  seed: async (db) => {
    fixture.agent = await newAgent(db, await newUser(db, 'owner'), 'old');
  },

  // Bug caught: an old agent that comes out 'refused' or null (it would change behaviour or fail the
  // not-null), or a check that lets a third value in or refuses the two allowed ones.
  afterUp: async (db) => {
    expect(
      await db.rows(`SELECT "continuePastContextLimit" FROM "agents" WHERE "id" = $1`, [
        fixture.agent,
      ]),
    ).toEqual([{ continuePastContextLimit: 'allowed' }]);
    await db.probe(async (queries) => {
      const set = async (value: string | null): Promise<string | null> =>
        queries.refusal(`UPDATE "agents" SET "continuePastContextLimit" = $1 WHERE "id" = $2`, [
          value,
          fixture.agent,
        ]);
      expect(await set('maybe')).toBe('agents_continuePastContextLimit_check');
      expect(
        await queries.refused(
          `UPDATE "agents" SET "continuePastContextLimit" = NULL WHERE "id" = $1`,
          [fixture.agent],
        ),
      ).toBe(true);
      expect(await set('refused')).toBeNull();
      expect(await set('allowed')).toBeNull();
    });
  },

  // Bug caught: a rollback that leaves the column or its check behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE table_name = 'agents' AND column_name = 'continuePastContextLimit'`,
      ),
    ).toBe(0);
  },
};

export default step;
