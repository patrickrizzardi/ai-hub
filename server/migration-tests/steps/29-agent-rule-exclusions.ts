import { expect } from 'bun:test';
import type { Step } from '../step';
import { assertLinksStayWithinAUser, assertTableGone, insertRole, roleFixture } from './25-roles';

/*
 * Migration 29 (agentRuleExclusions, the rules an agent opts out of). Runs over the rows migration
 * 25's step seeded, with agentRoles (26) and ruleRoles (27) in place.
 */

const step: Step = {
  afterUp: async (db) => {
    await assertLinksStayWithinAUser(db, {
      table: 'agentRuleExclusions',
      left: 'agentA',
      right: 'ruleB',
      columns: '"agentId", "ruleId"',
    });

    // Bug caught: deleting a role leaving link rows behind (a ghost role on an agent), or deleting
    // an agent's exclusions along with it (an exclusion is the agent's own choice, tied to no role).
    await db.probe(async (q) => {
      const { userA, agentA, ruleA } = roleFixture;
      const role = await insertRole(q, userA, 'Doomed');
      await q.rows(`INSERT INTO "agentRoles" ("agentId", "roleId", "userId") VALUES ($1, $2, $3)`, [
        agentA,
        role,
        userA,
      ]);
      await q.rows(`INSERT INTO "ruleRoles" ("ruleId", "roleId", "userId") VALUES ($1, $2, $3)`, [
        ruleA,
        role,
        userA,
      ]);
      await q.rows(
        `INSERT INTO "agentRuleExclusions" ("agentId", "ruleId", "userId") VALUES ($1, $2, $3)`,
        [agentA, ruleA, userA],
      );
      await q.rows(`DELETE FROM "roles" WHERE "id" = $1`, [role]);
      const count = async (table: string, column: string, id: number): Promise<number> =>
        q.count(`SELECT count(*)::int AS "n" FROM "${table}" WHERE "${column}" = $1`, [id]);
      expect(await count('agentRoles', 'roleId', role)).toBe(0);
      expect(await count('ruleRoles', 'roleId', role)).toBe(0);
      expect(await count('agentRuleExclusions', 'agentId', agentA)).toBe(1);
    });
  },
  afterDown: assertTableGone('agentRuleExclusions'),
};

export default step;
