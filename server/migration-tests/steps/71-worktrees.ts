import { expect } from 'bun:test';
import type { Db, Queries } from '../db';
import { newAccount, newAgent, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 71 (worktrees, projects.gitApproval, hubSettings.worktreeIdleDays, and git library
 * change requests), over a user with a project, a session and a pending rule request, and a second
 * user with a project of their own. High tier (migration; data integrity on a path that removes
 * folders and runs approved pushes): the constraints here are what keep a worktree on its own
 * user's project and session, one live worktree per session and per branch, its final status and
 * removedAt in step, and a git request a create. The up widens one constraint (declared) and
 * changes no row; the down deletes the git requests, which the reverse pass shows below.
 */

const fixture = {
  user: 0,
  other: 0,
  project: 0,
  otherProject: 0,
  session: '',
  otherSession: '',
  agent: 0,
};

const RULE = JSON.stringify({
  name: 'Style',
  description: 'How to write',
  content: 'Be brief.',
  trigger: { by: 'ALWAYS' },
  roleIds: [],
});

const GIT = JSON.stringify({ name: 'Push b to o/r', action: 'push' });

const newProject = async (q: Queries, userId: number, name: string): Promise<number> =>
  q.id(
    `INSERT INTO "projects" ("userId", "name", "workspacePath", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, now(), now())`,
    [userId, name, `/workspaces/${crypto.randomUUID()}`],
  );

// A worktree row with these columns over a live one of the fixture's session.
const worktree = async (
  q: Queries,
  fields: Record<string, unknown> = {},
): Promise<string | null> => {
  const row: Record<string, unknown> = {
    userId: fixture.user,
    projectId: fixture.project,
    sessionId: fixture.session,
    branch: 'agent/x',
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

const kinds = async (q: Queries): Promise<Array<string>> =>
  (
    await q.rows(`SELECT "kind" FROM "libraryChanges" WHERE "userId" = $1 ORDER BY "id"`, [
      fixture.user,
    ])
  ).map((row) => String(row['kind']));

const gitRequest = async (q: Queries, operation: string, kind = 'git'): Promise<string | null> =>
  q.refusal(
    `INSERT INTO "libraryChanges" ("userId", "proposerAgentId", "kind", "operation", "proposed", "reason")
     VALUES ($1, $2, $3, $4, $5, 'r')`,
    [fixture.user, fixture.agent, kind, operation, GIT],
  );

const errorOf = async (work: Promise<unknown>): Promise<string | null> =>
  work.then(
    () => null,
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );

const columnCount = async (db: Db): Promise<number> =>
  db.count(
    `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
      WHERE ("table_name" = 'projects' AND "column_name" = 'gitApproval')
         OR ("table_name" = 'hubSettings' AND "column_name" = 'worktreeIdleDays')
         OR "table_name" = 'worktrees'`,
  );

const step: Step = {
  declares: {
    constraints: {
      'libraryChanges.libraryChanges_kind_check': "widened to take 'git'",
    },
  },

  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.other = await newUser(db, 'other');
    fixture.agent = await newAgent(db, fixture.user, 'Coder');
    fixture.project = await newProject(db, fixture.user, 'Shop');
    fixture.otherProject = await newProject(db, fixture.other, 'Theirs');
    const accountId = await newAccount(db, fixture.user);
    fixture.session = await newSession(db, { accountId, userId: fixture.user });
    fixture.otherSession = await newSession(db, {
      accountId: await newAccount(db, fixture.other),
      userId: fixture.other,
    });
    await db.rows(
      `INSERT INTO "libraryChanges" ("userId", "proposerAgentId", "kind", "operation", "proposed", "reason")
       VALUES ($1, $2, 'rule', 'create', $3, 'r')`,
      [fixture.user, fixture.agent, RULE],
    );
  },

  // Bug caught: an existing project not starting on 'ask' (the owner's approval) or the switch
  // taking another value; a worktree on another user's project or session; two live worktrees for
  // one session or one branch; a removed worktree with no removedAt, or a live one with one; a
  // needsAttention worktree with no note, or an active one with one; two rows on one folder (the
  // sweep and every removal find a worktree by its path); a project deleted with its worktree rows
  // left behind; a git request that is not a create, or any other kind let in. The git request and the worktrees written here stay, so the down runs over them.
  afterUp: async (db) => {
    expect(
      await db.rows(`SELECT "gitApproval" FROM "projects" WHERE "id" = $1`, [fixture.project]),
    ).toEqual([{ gitApproval: 'ask' }]);
    expect(await worktree(db)).toBeNull();
    const [{ path: livePath } = { path: '' }] = await db.rows(
      `SELECT "path" FROM "worktrees" WHERE "sessionId" = $1`,
      [fixture.session],
    );
    await db.probe(async (q) => {
      expect([
        await worktree(q, { sessionId: null, branch: 'f', removedAt: new Date().toISOString() }),
        await worktree(q, { sessionId: null, branch: 'g', attention: 'Look at it' }),
        await worktree(q, {
          sessionId: null,
          branch: 'h',
          status: 'removed',
          removedAt: new Date().toISOString(),
          path: livePath,
        }),
      ]).toEqual(['worktrees_removed_check', 'worktrees_attention_check', 'worktrees_path_key']);
      // deleting a project deletes its worktree rows (its folders go with the hub's sweep)
      const doomed = await newProject(q, fixture.user, 'Doomed');
      expect(await worktree(q, { sessionId: null, branch: 'i', projectId: doomed })).toBeNull();
      await q.rows(`DELETE FROM "projects" WHERE "id" = $1`, [doomed]);
      expect(
        await q.count(`SELECT count(*)::int AS "n" FROM "worktrees" WHERE "projectId" = $1`, [
          doomed,
        ]),
      ).toBe(0);
    });
    await db.probe(async (q) => {
      expect([
        await q.refusal(`UPDATE "projects" SET "gitApproval" = 'never' WHERE "id" = $1`, [
          fixture.project,
        ]),
        await worktree(q, { sessionId: null, branch: 'p', projectId: fixture.otherProject }),
        await worktree(q, { sessionId: fixture.otherSession, branch: 'q' }),
        await worktree(q, { branch: 'agent/y' }),
        await worktree(q, { sessionId: null }),
        await worktree(q, { status: 'removed' }),
        await worktree(q, { sessionId: null, branch: 'b', status: 'needsAttention' }),
        await worktree(q, { sessionId: null, branch: 'c', removalReason: 'gone' }),
        await worktree(q, { sessionId: null, branch: 'd', pushedSha: 'abc' }),
        await worktree(q, { sessionId: null, branch: 'f', startSha: 'xyz' }),
        await worktree(q, { sessionId: null, branch: 'e', status: 'lost' }),
        await gitRequest(q, 'update'),
        await gitRequest(q, 'create', 'bogus'),
      ]).toEqual([
        'projects_gitApproval_check',
        'worktrees_project_fkey',
        'worktrees_session_fkey',
        'worktrees_session_live_key',
        'worktrees_branch_live_key',
        'worktrees_removed_check',
        'worktrees_attention_check',
        'worktrees_removalReason_check',
        'worktrees_pushedSha_check',
        'worktrees_startSha_check',
        'worktrees_status_check',
        'libraryChanges_git_create_only',
        'libraryChanges_kind_check',
      ]);
      // a removed worktree frees its session and branch for a new one
      await q.rows(
        `UPDATE "worktrees" SET "status" = 'merged', "removedAt" = now() WHERE "sessionId" = $1`,
        [fixture.session],
      );
      expect(await worktree(q)).toBeNull();
    });
    expect(await gitRequest(db, 'create')).toBeNull();
    // deleting the session keeps the worktree, with no session
    const other = await newSession(db, {
      accountId: await newAccount(db, fixture.user),
      userId: fixture.user,
    });
    expect(await worktree(db, { sessionId: other, branch: 'agent/kept' })).toBeNull();
    await db.rows(`DELETE FROM "sessions" WHERE "id" = $1`, [other]);
    expect(
      await db.rows(`SELECT "sessionId" FROM "worktrees" WHERE "branch" = 'agent/kept'`),
    ).toEqual([{ sessionId: null }]);
  },

  // Bug caught: a down that drops live worktrees (sessions' work, which the older code would never
  // clean up) instead of refusing with how many.
  beforeDown: async (db) => {
    const live = await db.count(
      `SELECT count(*)::int AS "n" FROM "worktrees" WHERE "status" IN ('active', 'needsAttention')`,
    );
    expect(live).toBeGreaterThan(0);
    expect(await errorOf(db.migrate('71-worktrees', 'down'))).toBe(
      `Cannot roll back migration 71: ${live} ${live === 1 ? 'worktree is' : 'worktrees are'} still live (active or needsAttention). ` +
        'Remove them with worktree_remove or DELETE /api/v1/worktrees/:id first, then roll back again, and only then deploy the older code.',
    );
    // the owner removes them, as the refusal asks, so the down can run
    await db.rows(
      `UPDATE "worktrees" SET "status" = 'removed', "removedAt" = now(), "attention" = NULL
        WHERE "status" IN ('active', 'needsAttention')`,
    );
  },

  // Bug caught: a down that fails on the git request the narrow check would refuse, deletes a
  // request of another kind with it, or leaves the table or a column behind.
  afterDown: async (db) => {
    expect(await kinds(db)).toEqual(['rule']);
    expect(await columnCount(db)).toBe(0);
    expect(await gitRequest(db, 'create')).toBe('libraryChanges_kind_check');
  },
};

export default step;
