import type { Step } from '../step';
import { assertHighLinksStayWithinAUser, assertHighDownLeavesNoTable } from './25-roles';

/*
 * Migration 27 (ruleRoles, the roles a rule is sent to). Runs over the rows migration 25's step seeded.
 */

const step: Step = {
  afterUp: async (db) =>
    assertHighLinksStayWithinAUser(db, {
      table: 'ruleRoles',
      left: 'ruleA',
      right: 'roleB',
      columns: '"ruleId", "roleId"',
    }),
  afterDown: assertHighDownLeavesNoTable('ruleRoles'),
};

export default step;
