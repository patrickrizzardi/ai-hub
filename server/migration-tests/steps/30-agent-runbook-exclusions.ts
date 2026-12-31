import type { Step } from '../step';
import { assertHighLinksStayWithinAUser, assertHighDownLeavesNoTable } from './25-roles';

/*
 * Migration 30 (agentRunbookExclusions, the runbooks an agent opts out of). Runs over the rows migration 25's step seeded.
 */

const step: Step = {
  afterUp: async (db) =>
    assertHighLinksStayWithinAUser(db, {
      table: 'agentRunbookExclusions',
      left: 'agentB',
      right: 'runbookA',
      columns: '"agentId", "runbookId"',
    }),
  afterDown: assertHighDownLeavesNoTable('agentRunbookExclusions'),
};

export default step;
