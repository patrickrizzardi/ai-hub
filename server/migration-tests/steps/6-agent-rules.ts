import { expect } from 'bun:test';
import type { Db, Queries } from '../db';
import { newAgent, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 6 (agentRules, the first link table whose keys carry userId), over two users' agents
 * and rules. The steps of 7, 13 and 14, the other link tables of the same shape, run over the same
 * two users, `linkFixture`, and add the rows their own tables link.
 */

export const linkFixture = {
  userA: 0,
  userB: 0,
  agentA: 0,
  agentB: 0,
  ruleA: 0,
  ruleB: 0,
};

const newRule = async (q: Queries, userId: number): Promise<number> =>
  q.id(
    `INSERT INTO "rules" ("userId", "name", "description", "content", "trigger", "createdAt", "updatedAt")
     VALUES ($1, $2, 'd', 'c', '{"by":"ALWAYS"}', now(), now())`,
    [userId, `link-${crypto.randomUUID()}`],
  );

// One side of a link: its column, user A's row, user B's row, and the key that checks it.
interface Side {
  column: string;
  a: number;
  b: number;
  key: string;
}

/*
 * Bug caught: a link table whose foreign key on one side does not carry userId, so one user's
 * agent (or project) is linked to another user's rule, runbook, tag or project with no error,
 * invisible until someone reads it. Each refusal names the key that must refuse it, so a key that
 * lost its userId column lets that row in and fails here.
 */
export const assertLinkKeysCarryUser = async (
  db: Db,
  table: string,
  left: Side,
  right: Side,
): Promise<void> => {
  const { userA, userB } = linkFixture;
  await db.probe(async (q) => {
    const link = async (userId: number, leftId: number, rightId: number): Promise<string | null> =>
      q.refusal(
        `INSERT INTO "${table}" ("${left.column}", "${right.column}", "userId") VALUES ($1, $2, $3)`,
        [leftId, rightId, userId],
      );
    // A's row on the left, B's on the right: the key on the side that is not the link's user refuses
    expect(await link(userA, left.a, right.b)).toBe(right.key);
    expect(await link(userB, left.a, right.b)).toBe(left.key);
    // both rows the link's user's: accepted
    expect(await link(userA, left.a, right.a)).toBeNull();
    expect(await link(userB, left.b, right.b)).toBeNull();
  });
};

const step: Step = {
  seed: async (db) => {
    const f = linkFixture;
    f.userA = await newUser(db, 'link-a');
    f.userB = await newUser(db, 'link-b');
    f.agentA = await newAgent(db, f.userA);
    f.agentB = await newAgent(db, f.userB);
    f.ruleA = await newRule(db, f.userA);
    f.ruleB = await newRule(db, f.userB);
  },

  afterUp: async (db) => {
    const f = linkFixture;
    await assertLinkKeysCarryUser(
      db,
      'agentRules',
      { column: 'agentId', a: f.agentA, b: f.agentB, key: 'agentRules_agent_fkey' },
      { column: 'ruleId', a: f.ruleA, b: f.ruleB, key: 'agentRules_rule_fkey' },
    );
  },
};

export default step;
