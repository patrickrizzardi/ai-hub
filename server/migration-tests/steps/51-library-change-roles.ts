import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAgent, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 51 (library change requests for roles), over a user with a pending rule request. High
 * tier (migration; data integrity). The up redefines one constraint; the down deletes the role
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

// A pending create request of this kind from the fixture's agent.
const request = async (q: Queries, kind: string, proposed: string): Promise<number> =>
  q.id(
    `INSERT INTO "libraryChanges" ("userId", "proposerAgentId", "kind", "operation", "proposed", "reason")
     VALUES ($1, $2, $3, 'create', $4, 'r')`,
    [fixture.user, fixture.agent, kind, proposed],
  );

const kinds = async (q: Queries): Promise<Array<unknown>> =>
  (
    await q.rows(
      `SELECT "kind", "status" FROM "libraryChanges" WHERE "userId" = $1 ORDER BY "id"`,
      [fixture.user],
    )
  ).map((row) => `${String(row['kind'])} ${String(row['status'])}`);

const step: Step = {
  declares: {
    constraints: {
      'libraryChanges.libraryChanges_kind_check': "widened to take 'role'",
    },
  },

  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.agent = await newAgent(db, fixture.user, 'Writer');
    await request(db, 'rule', RULE);
  },

  // Bug caught: the up leaving role requests refused, letting any other kind in, or touching an
  // existing request. The role requests written here stay, so the down below runs over them.
  afterUp: async (db) => {
    const newer = await request(db, 'role', '{"name":"Reviewers"}');
    const older = await request(db, 'role', '{"name":"reviewers"}');
    await db.rows(
      `UPDATE "libraryChanges" SET "status" = 'replaced', "decidedAt" = now(), "replacedById" = $1
       WHERE "id" = $2`,
      [newer, older],
    );
    expect(await kinds(db)).toEqual(['rule pending', 'role pending', 'role replaced']);
    expect(
      await db.refusal(
        `INSERT INTO "libraryChanges" ("userId", "kind", "operation", "proposed", "reason")
         VALUES ($1, 'tag', 'create', '{}', 'r')`,
        [fixture.user],
      ),
    ).toBe('libraryChanges_kind_check');
  },

  // Bug caught: a down that fails on the role requests the narrow check would refuse, deletes a
  // request of another kind with them, or does not bring the narrow check back.
  afterDown: async (db) => {
    expect(await kinds(db)).toEqual(['rule pending']);
    expect(
      await db.refusal(
        `INSERT INTO "libraryChanges" ("userId", "kind", "operation", "proposed", "reason")
         VALUES ($1, 'role', 'create', '{"name":"x"}', 'r')`,
        [fixture.user],
      ),
    ).toBe('libraryChanges_kind_check');
  },
};

export default step;
