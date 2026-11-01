import type { Step } from '../step';
import { assertLinksStayWithinAUser, assertTableGone } from './25-roles';

/*
 * Migration 30 (agentRunbookExclusions, the runbooks an agent opts out of). Runs over the rows migration 25's step seeded.
 */

const step: Step = {
  afterUp: async (db) =>
    assertLinksStayWithinAUser(db, {
      table: 'agentRunbookExclusions',
      left: 'agentB',
      right: 'runbookA',
      columns: '"agentId", "runbookId"',
    }),
  afterDown: assertTableGone('agentRunbookExclusions'),
};

export default step;
