import type { Step } from '../step';
import { assertHighLinksStayWithinAUser, assertHighDownLeavesNoTable } from './25-roles';

/*
 * Migration 28 (runbookRoles, the roles a runbook is offered to). Runs over the rows migration 25's step seeded.
 */

const step: Step = {
  afterUp: async (db) =>
    assertHighLinksStayWithinAUser(db, {
      table: 'runbookRoles',
      left: 'runbookA',
      right: 'roleB',
      columns: '"runbookId", "roleId"',
    }),
  afterDown: assertHighDownLeavesNoTable('runbookRoles'),
};

export default step;
