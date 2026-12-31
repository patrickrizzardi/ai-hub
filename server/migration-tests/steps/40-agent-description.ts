import { expect } from 'bun:test';
import type { Queries } from '../db';
import type { Step } from '../step';
import { roleFixture } from './25-roles';

/*
 * Migration 40 (an agent's description), over the agents migration 25's step seeded.
 */

const descriptions = async (q: Queries): Promise<Array<unknown>> =>
  q.rows(`SELECT "description" FROM "agents" WHERE "id" = ANY($1) ORDER BY "id"`, [
    [roleFixture.agentA, roleFixture.agentB],
  ]);

const describeAgentA = (text: string): [string, Array<unknown>] => [
  `UPDATE "agents" SET "description" = $1 WHERE "id" = $2`,
  [text, roleFixture.agentA],
];

const step: Step = {
  afterUp: async function highDescriptionColumnNotNullOrDefaultedOrUnbounded(db) {
    expect(await descriptions(db)).toEqual([{ description: null }, { description: null }]);
    await db.probe(async (q) => {
      expect(await q.refusal(...describeAgentA('x'.repeat(255)))).toBeNull();
      expect(await q.refusal(...describeAgentA('x'.repeat(256)))).not.toBeNull();
    });
    // a described agent, which the reverse pass then rolls back over
    await db.rows(...describeAgentA('Runs one phase'));
  },

  afterDown: async function highDownFailsOrLeavesColumnOrLosesAgent(db) {
    expect(
      await db.rows(
        `SELECT "column_name" FROM "information_schema"."columns"
         WHERE "table_name" = 'agents' AND "column_name" = 'description'`,
      ),
    ).toEqual([]);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "agents" WHERE "userId" = ANY($1)`, [
        [roleFixture.userA, roleFixture.userB],
      ]),
    ).toBe(2);
  },
};

export default step;
