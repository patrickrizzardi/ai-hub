import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAgent, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 53 (library change requests that delete), over a user with a pending rule update. High
 * tier (migration; data integrity). The up redefines two constraints; the down deletes the delete
 * requests, which the reverse pass shows below.
 */

const fixture = { user: 0, agent: 0 };

const RULE = JSON.stringify({
  name: 'Style',
  description: 'How to write',
  content: 'Be brief.',
  trigger: { by: 'ALWAYS' },
  roleIds: [],
});

// A pending request of this operation on rule 1 from the fixture's agent; base null when asked.
const request = async (
  q: Queries,
  operation: string,
  base: string | null = RULE,
): Promise<number> =>
  q.id(
    `INSERT INTO "libraryChanges" ("userId", "proposerAgentId", "kind", "operation", "targetId", "base", "proposed", "reason")
     VALUES ($1, $2, 'rule', $3, 1, $4, $5, 'r')`,
    [fixture.user, fixture.agent, operation, base, RULE],
  );

const operations = async (q: Queries): Promise<Array<unknown>> =>
  (
    await q.rows(
      `SELECT "operation", "status" FROM "libraryChanges" WHERE "userId" = $1 ORDER BY "id"`,
      [fixture.user],
    )
  ).map((row) => `${String(row['operation'])} ${String(row['status'])}`);

// The insert of a request of this operation and base, for a refusal check.
const insertOf = (operation: string, base: string | null): [string, Array<unknown>] => [
  `INSERT INTO "libraryChanges" ("userId", "kind", "operation", "targetId", "base", "proposed", "reason")
   VALUES ($1, 'rule', $2, 1, $3, $4, 'r')`,
  [fixture.user, operation, base, RULE],
];

const step: Step = {
  declares: {
    constraints: {
      'libraryChanges.libraryChanges_operation_check': "widened to take 'delete'",
      'libraryChanges.libraryChanges_update_has_target': 'a delete needs a target and a base too',
    },
  },

  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.agent = await newAgent(db, fixture.user, 'Writer');
    await request(db, 'update');
  },

  // Bug caught: the up leaving delete requests refused, letting a delete in with no base (its stale
  // check would have nothing to compare), letting any other operation in, or touching an existing
  // request. The delete requests written here stay, so the down below runs over them.
  afterUp: async (db) => {
    const newer = await request(db, 'delete');
    const older = await request(db, 'delete');
    await db.rows(
      `UPDATE "libraryChanges" SET "status" = 'replaced', "decidedAt" = now(), "replacedById" = $1
       WHERE "id" = $2`,
      [newer, older],
    );
    expect(await operations(db)).toEqual(['update pending', 'delete pending', 'delete replaced']);
    expect(await db.refusal(...insertOf('delete', null))).toBe('libraryChanges_update_has_target');
    expect(await db.refusal(...insertOf('archive', RULE))).toBe('libraryChanges_operation_check');
  },

  // Bug caught: a down that fails on the delete requests the narrow checks would refuse, deletes a
  // request of another operation with them, or does not bring the narrow check back.
  afterDown: async (db) => {
    expect(await operations(db)).toEqual(['update pending']);
    expect(await db.refusal(...insertOf('delete', RULE))).toBe('libraryChanges_operation_check');
  },
};

export default step;
