import type { Step } from '../step';
import { assertLinksStayWithinAUser, assertTableGone } from './25-roles';

/*
 * Migration 28 (runbookRoles, the roles a runbook is offered to). Runs over the rows migration 25's step seeded.
 */

const step: Step = {
  afterUp: async (db) =>
    assertLinksStayWithinAUser(db, {
      table: 'runbookRoles',
      left: 'runbookA',
      right: 'roleB',
      columns: '"runbookId", "roleId"',
    }),
  afterDown: assertTableGone('runbookRoles'),
};

export default step;
