import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAgent, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 57 (library change requests for the org chart), over a user with a pending rule
 * request. High tier (migration; data integrity on the approval-gated write path). The up
 * redefines one constraint and adds one; the down deletes the org requests, which the reverse pass
 * shows below.
 */

const fixture = { user: 0, agent: 0 };

const RULE = JSON.stringify({
  name: 'Style',
  description: 'How to write',
  content: 'Be brief.',
  trigger: { by: 'ALWAYS' },
  roleIds: [],
});

const CHART = JSON.stringify({ name: 'Org chart', seats: [], lines: [], ownerLines: [] });
const SEATED = JSON.stringify({
  name: 'Org chart',
  seats: [1],
  lines: [],
  ownerLines: [],
  edits: [{ op: 'addSeat', agentId: 1 }],
});

// A pending request from the fixture's agent: an update of the user's chart, or a rule create.
const request = async (q: Queries, kind: 'org' | 'rule', proposed: string): Promise<number> =>
  kind === 'org'
    ? q.id(
        `INSERT INTO "libraryChanges" ("userId", "proposerAgentId", "kind", "operation", "targetId", "base", "proposed", "reason")
         VALUES ($1, $2, 'org', 'update', $1, $3, $4, 'r')`,
        [fixture.user, fixture.agent, CHART, proposed],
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

// The constraint that refuses an org request of this operation, target and base.
const orgRefusal = async (
  q: Queries,
  operation: string,
  targetId: number | null,
  base: string | null,
): Promise<string | null> =>
  q.refusal(
    `INSERT INTO "libraryChanges" ("userId", "kind", "operation", "targetId", "base", "proposed", "reason")
     VALUES ($1, 'org', $2, $3, $4, $5, 'r')`,
    [fixture.user, operation, targetId, base, SEATED],
  );

const step: Step = {
  declares: {
    constraints: {
      'libraryChanges.libraryChanges_kind_check': "widened to take 'org'",
    },
  },

  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.agent = await newAgent(db, fixture.user, 'Writer');
    await request(db, 'rule', RULE);
  },

  // Bug caught: the up leaving org requests refused, letting a chart be created or deleted by
  // request (a request edits the one chart there is), letting any other kind in, or touching an
  // existing request. The org requests written here stay, so the down below runs over them.
  afterUp: async (db) => {
    const newer = await request(db, 'org', SEATED);
    const older = await request(db, 'org', SEATED);
    await db.rows(
      `UPDATE "libraryChanges" SET "status" = 'replaced', "decidedAt" = now(), "replacedById" = $1
       WHERE "id" = $2`,
      [newer, older],
    );
    expect(await kinds(db)).toEqual(['rule pending', 'org pending', 'org replaced']);
    expect(await orgRefusal(db, 'create', null, null)).toBe('libraryChanges_org_update_only');
    expect(await orgRefusal(db, 'delete', fixture.user, CHART)).toBe(
      'libraryChanges_org_update_only',
    );
    expect(
      await db.refusal(
        `INSERT INTO "libraryChanges" ("userId", "kind", "operation", "proposed", "reason")
         VALUES ($1, 'tag', 'create', '{}', 'r')`,
        [fixture.user],
      ),
    ).toBe('libraryChanges_kind_check');
  },

  // Bug caught: a down that fails on the org requests the narrow check would refuse, deletes a
  // request of another kind with them, or does not bring the narrow check back.
  afterDown: async (db) => {
    expect(await kinds(db)).toEqual(['rule pending']);
    expect(await orgRefusal(db, 'update', fixture.user, CHART)).toBe('libraryChanges_kind_check');
  },
};

export default step;
