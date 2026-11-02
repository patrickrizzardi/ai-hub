import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAgent, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 56 (library change requests for a project's description), over a user with a pending
 * rule request. High tier (migration; data integrity on the approval-gated write path). The up
 * redefines one constraint and adds one; the down deletes the project requests, which the reverse
 * pass shows below.
 */

const fixture = { user: 0, agent: 0 };

const RULE = JSON.stringify({
  name: 'Style',
  description: 'How to write',
  content: 'Be brief.',
  trigger: { by: 'ALWAYS' },
  roleIds: [],
});

const PROJECT = JSON.stringify({ name: 'hub', description: '' });
const DESCRIBED = JSON.stringify({ name: 'hub', description: 'The agent hub' });

// A pending request from the fixture's agent: an update of project 1, or a rule create.
const request = async (q: Queries, kind: 'project' | 'rule', proposed: string): Promise<number> =>
  kind === 'project'
    ? q.id(
        `INSERT INTO "libraryChanges" ("userId", "proposerAgentId", "kind", "operation", "targetId", "base", "proposed", "reason")
         VALUES ($1, $2, 'project', 'update', 1, $3, $4, 'r')`,
        [fixture.user, fixture.agent, PROJECT, proposed],
      )
    : q.id(
        `INSERT INTO "libraryChanges" ("userId", "proposerAgentId", "kind", "operation", "proposed", "reason")
         VALUES ($1, $2, 'rule', 'create', $3, 'r')`,
        [fixture.user, fixture.agent, proposed],
      );

const kinds = async (q: Queries): Promise<Array<unknown>> =>
  (
    await q.rows(
      `SELECT "kind", "status" FROM "libraryChanges" WHERE "userId" = $1 ORDER BY "id"`,
      [fixture.user],
    )
  ).map((row) => `${String(row['kind'])} ${String(row['status'])}`);

// The constraint that refuses a project request of this operation, target and base.
const projectRefusal = async (
  q: Queries,
  operation: string,
  targetId: number | null,
  base: string | null,
): Promise<string | null> =>
  q.refusal(
    `INSERT INTO "libraryChanges" ("userId", "kind", "operation", "targetId", "base", "proposed", "reason")
     VALUES ($1, 'project', $2, $3, $4, $5, 'r')`,
    [fixture.user, operation, targetId, base, DESCRIBED],
  );

const step: Step = {
  declares: {
    constraints: {
      'libraryChanges.libraryChanges_kind_check': "widened to take 'project'",
    },
  },

  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.agent = await newAgent(db, fixture.user, 'Writer');
    await request(db, 'rule', RULE);
  },

  // Bug caught: the up leaving project requests refused, letting a project be created or deleted by
  // request (where it lives is the owner's alone), letting any other kind in, or touching an
  // existing request. The project requests written here stay, so the down below runs over them.
  afterUp: async (db) => {
    const newer = await request(db, 'project', DESCRIBED);
    const older = await request(db, 'project', JSON.stringify({ name: 'hub', description: 'Hub' }));
    await db.rows(
      `UPDATE "libraryChanges" SET "status" = 'replaced', "decidedAt" = now(), "replacedById" = $1
       WHERE "id" = $2`,
      [newer, older],
    );
    expect(await kinds(db)).toEqual(['rule pending', 'project pending', 'project replaced']);
    expect(await projectRefusal(db, 'create', null, null)).toBe(
      'libraryChanges_project_update_only',
    );
    expect(await projectRefusal(db, 'delete', 1, PROJECT)).toBe(
      'libraryChanges_project_update_only',
    );
    expect(
      await db.refusal(
        `INSERT INTO "libraryChanges" ("userId", "kind", "operation", "proposed", "reason")
         VALUES ($1, 'tag', 'create', '{}', 'r')`,
        [fixture.user],
      ),
    ).toBe('libraryChanges_kind_check');
  },

  // Bug caught: a down that fails on the project requests the narrow check would refuse, deletes a
  // request of another kind with them, or does not bring the narrow check back.
  afterDown: async (db) => {
    expect(await kinds(db)).toEqual(['rule pending']);
    expect(await projectRefusal(db, 'update', 1, PROJECT)).toBe('libraryChanges_kind_check');
  },
};

export default step;
