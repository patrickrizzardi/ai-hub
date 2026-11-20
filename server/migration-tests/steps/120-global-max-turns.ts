import { expect } from 'bun:test';
import { newAgent, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 120 (hubSettings.maxTurns and refuseContextLimitWorkers added; agents.maxTurns, 113,
 * dropped), over two agents from before it, one with a per-agent cap of 120 and one with none.
 * High tier (migration; it drops a column that held owner-set values). The agents must survive the
 * drop, the new settings must read as "not stored" so the environment or default applies, and the
 * down must bring the column back empty with 113's check.
 *
 * Dropped values (the live database's agents.maxTurns, read with
 *   SELECT id, name, "maxTurns" FROM agents WHERE "maxTurns" IS NOT NULL):
 * 0 of 48 agents had maxTurns set (live read 2026-11-20); nothing dropped. The declarations below
 * name the column because the drop is a drop; the live data it meets holds no value.
 */

const fixture = { capped: 0, uncapped: 0 };

const step: Step = {
  declares: {
    columns: {
      'agents.maxTurns':
        'Max turns is one hub setting now (hubSettings.maxTurns); every run takes it, so a per-agent cap is gone with its values',
    },
    constraints: {
      'agents.agents_maxTurns_check': 'goes with the column it checked',
    },
  },

  seed: async (db) => {
    const owner = await newUser(db, 'owner');
    fixture.capped = await newAgent(db, owner, 'capped');
    fixture.uncapped = await newAgent(db, owner, 'uncapped');
    await db.rows(`UPDATE "agents" SET "maxTurns" = 120 WHERE "id" = $1`, [fixture.capped]);
  },

  // Bug caught: an agent lost with the column, the column or its check left behind, or a new
  // setting that reads as stored (it must be null, so HUB_MAX_TURNS or the default applies).
  afterUp: async (db) => {
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "agents" WHERE "id" = ANY($1)`, [
        [fixture.capped, fixture.uncapped],
      ]),
    ).toBe(2);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE table_name = 'agents' AND column_name = 'maxTurns'`,
      ),
    ).toBe(0);
    expect(
      await db.rows(`SELECT "maxTurns", "refuseContextLimitWorkers" FROM "hubSettings"`),
    ).toEqual([{ maxTurns: null, refuseContextLimitWorkers: null }]);
  },

  // Bug caught: a rollback that leaves the settings columns behind, brings the column back with a
  // default (every agent would then carry a cap nobody set) or without 113's check. The dropped
  // value of the capped agent does not come back: that is the declared cost of the up.
  afterDown: async (db) => {
    expect(
      await db.rows(`SELECT "id", "maxTurns" FROM "agents" WHERE "id" = ANY($1) ORDER BY "id"`, [
        [fixture.capped, fixture.uncapped],
      ]),
    ).toEqual([
      { id: fixture.capped, maxTurns: null },
      { id: fixture.uncapped, maxTurns: null },
    ]);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE table_name = 'hubSettings'
            AND column_name IN ('maxTurns', 'refuseContextLimitWorkers')`,
      ),
    ).toBe(0);
    await db.probe(async (queries) => {
      const set = async (value: number): Promise<string | null> =>
        queries.refusal(`UPDATE "agents" SET "maxTurns" = $1 WHERE "id" = $2`, [
          value,
          fixture.capped,
        ]);
      expect(await set(0)).toBe('agents_maxTurns_check');
      expect(await set(201)).toBe('agents_maxTurns_check');
      expect(await set(200)).toBeNull();
    });
  },
};

export default step;
