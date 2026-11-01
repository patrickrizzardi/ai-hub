import type { Step } from '../step';
import { assertLinksStayWithinAUser, assertTableGone } from './25-roles';

/*
 * Migration 27 (ruleRoles, the roles a rule is sent to). Runs over the rows migration 25's step seeded.
 */

const step: Step = {
  afterUp: async (db) =>
    assertLinksStayWithinAUser(db, {
      table: 'ruleRoles',
      left: 'ruleA',
      right: 'roleB',
      columns: '"ruleId", "roleId"',
    }),
  afterDown: assertTableGone('ruleRoles'),
};

export default step;
