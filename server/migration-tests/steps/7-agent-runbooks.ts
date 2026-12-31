import type { Step } from '../step';
import { assertHighLinkKeysCarryUser, linkFixture } from './6-agent-rules';

/*
 * Migration 7 (agentRunbooks), over the users and agents migration 6's step seeded and a runbook
 * of each user.
 */

const runbooks = { a: 0, b: 0 };

const step: Step = {
  seed: async (db) => {
    const insert = async (userId: number): Promise<number> =>
      db.id(
        `INSERT INTO "runbooks" ("userId", "name", "description", "content", "createdAt", "updatedAt")
         VALUES ($1, $2, 'd', 'c', now(), now())`,
        [userId, `link-${crypto.randomUUID()}`],
      );
    runbooks.a = await insert(linkFixture.userA);
    runbooks.b = await insert(linkFixture.userB);
  },

  afterUp: async (db) => {
    const f = linkFixture;
    await assertHighLinkKeysCarryUser(
      db,
      'agentRunbooks',
      { column: 'agentId', a: f.agentA, b: f.agentB, key: 'agentRunbooks_agent_fkey' },
      { column: 'runbookId', a: runbooks.a, b: runbooks.b, key: 'agentRunbooks_runbook_fkey' },
    );
  },
};

export default step;
