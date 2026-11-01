import type { Step } from '../step';
import { assertLinksStayWithinAUser, assertTableGone } from './25-roles';

/*
 * Migration 26 (agentRoles, the roles an agent holds). Runs over the rows migration 25's step seeded.
 */

const step: Step = {
  afterUp: async (db) =>
    assertLinksStayWithinAUser(db, {
      table: 'agentRoles',
      left: 'agentA',
      right: 'roleB',
      columns: '"agentId", "roleId"',
    }),
  afterDown: assertTableGone('agentRoles'),
};

export default step;
