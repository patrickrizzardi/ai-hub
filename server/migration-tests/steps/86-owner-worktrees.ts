import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 86 (worktrees.kind, the owner's own worktrees), over a user with a project, a session
 * with a live worktree and a session-less worktree from before it. High tier (migration; data
 * integrity on a path that removes folders): the checks are what keep an owner worktree from ever
 * belonging to a session, which the reconcile pass would then judge by. A pure add: no row is lost
 * or rewritten, which the chain's judgement of the up shows with no declaration here.
 */

const fixture = { user: 0, project: 0, session: '' };

// A worktree row of the fixture's project with these columns over a session-less one on a new branch.
const worktree = async (q: Queries, fields: Record<string, unknown>): Promise<string | null> => {
  const row: Record<string, unknown> = {
    userId: fixture.user,
    projectId: fixture.project,
    sessionId: null,
    branch: `b-${crypto.randomUUID().slice(0, 8)}`,
    baseBranch: 'main',
    path: `/worktrees/${crypto.randomUUID()}`,
    ...fields,
  };
  const names = Object.keys(row);
  return q.refusal(
    `INSERT INTO "worktrees" (${names.map((name) => `"${name}"`).join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
};

const errorOf = async (work: Promise<unknown>): Promise<string | null> =>
  work.then(
    () => null,
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.project = await db.id(
      `INSERT INTO "projects" ("userId", "name", "workspacePath", "createdAt", "updatedAt")
       VALUES ($1, 'Shop', $2, now(), now())`,
      [fixture.user, `/workspaces/${crypto.randomUUID()}`],
    );
    fixture.session = await newSession(db, {
      accountId: await newAccount(db, fixture.user),
      userId: fixture.user,
    });
    expect(await worktree(db, { sessionId: fixture.session, branch: 'agent/live' })).toBeNull();
    expect(await worktree(db, { branch: 'agent/orphaned' })).toBeNull();
  },

  // Bug caught: an existing worktree that does not read as an agent's (the reconcile pass would
  // stop judging it, and its folder would stay forever); an owner worktree given a session (its
  // session's end would remove it); a kind outside the two; an agent worktree refused once its
  // session is deleted (migration 71's ON DELETE SET NULL would then fail); an owner worktree
  // allowed on a branch a live worktree of the project already has.
  afterUp: async (db) => {
    expect(
      await db.rows(
        `SELECT "branch", "kind" FROM "worktrees" WHERE "userId" = $1 ORDER BY "branch"`,
        [fixture.user],
      ),
    ).toEqual([
      { branch: 'agent/live', kind: 'agent' },
      { branch: 'agent/orphaned', kind: 'agent' },
    ]);
    await db.probe(async (q) => {
      expect([
        await worktree(q, { kind: 'owner', sessionId: fixture.session }),
        await worktree(q, { kind: 'bogus' }),
        await worktree(q, { kind: 'owner', branch: 'agent/live' }),
        await worktree(q, { kind: 'agent' }),
      ]).toEqual([
        'worktrees_owner_session_check',
        'worktrees_kind_check',
        'worktrees_branch_live_key',
        null,
      ]);
    });
    // a live owner worktree stays, so the down runs over it
    expect(await worktree(db, { kind: 'owner', branch: 'owner-shop' })).toBeNull();
  },

  // Bug caught: a down that drops the kind of a live owner worktree, which the older code would
  // read as an agent's with its session deleted and remove once idle, instead of refusing.
  beforeDown: async (db) => {
    expect(await errorOf(db.migrate('86-owner-worktrees', 'down'))).toBe(
      'Cannot roll back migration 86: 1 owner worktree is still live. ' +
        'Remove them with DELETE /api/v1/worktrees/:id first, then roll back again, and only then deploy the older code.',
    );
    // the owner removes it, as the refusal asks, so the down can run
    await db.rows(
      `UPDATE "worktrees" SET "status" = 'removed', "removedAt" = now()
        WHERE "kind" = 'owner' AND "status" IN ('active', 'needsAttention')`,
    );
  },

  // Bug caught: a down that leaves the column or a check behind, or drops a worktree row with it.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
          WHERE "table_name" = 'worktrees' AND "column_name" = 'kind'`,
      ),
    ).toBe(0);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "pg_constraint"
          WHERE "conname" IN ('worktrees_kind_check', 'worktrees_owner_session_check')`,
      ),
    ).toBe(0);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "worktrees" WHERE "userId" = $1`, [
        fixture.user,
      ]),
    ).toBe(3);
  },
};

export default step;
