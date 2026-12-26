import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

const fixture = { user: 0, project: 0, worktreeBefore: 0 };

const worktreeInsert = async (
  db: Queries,
  fields: Record<string, unknown>,
): Promise<string | null> => {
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
  return db.refusal(
    `INSERT INTO "worktrees" (${names.map((name) => `"${name}"`).join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
};

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'review owner');
    fixture.project = await db.id(
      `INSERT INTO "projects" ("userId", "name", "workspacePath", "createdAt", "updatedAt")
       VALUES ($1, 'Shop', $2, now(), now())`,
      [fixture.user, `/workspaces/${crypto.randomUUID()}`],
    );
    const session = await newSession(db, {
      accountId: await newAccount(db, fixture.user),
      userId: fixture.user,
    });
    fixture.worktreeBefore = await db.id(
      `INSERT INTO "worktrees" ("userId", "projectId", "sessionId", "branch", "baseBranch", "path")
       VALUES ($1, $2, $3, 'agent/before', 'main', $4)`,
      [fixture.user, fixture.project, session, `/worktrees/${crypto.randomUUID()}`],
    );
  },

  afterUp: async (db) => {
    expect(
      await db.one(`SELECT "branch", "reviewPull" FROM "worktrees" WHERE "id" = $1`, [
        fixture.worktreeBefore,
      ]),
    ).toEqual({ branch: 'agent/before', reviewPull: null });
    await db.probe(async (queries) => {
      expect(await worktreeInsert(queries, { reviewPull: 7 })).toBeNull();
      expect(await worktreeInsert(queries, { reviewPull: 0 })).toBe('worktrees_review_pull_check');
    });
  },

  afterDown: async (db) => {
    expect(
      await db.one(`SELECT "branch" FROM "worktrees" WHERE "id" = $1`, [fixture.worktreeBefore]),
    ).toEqual({ branch: 'agent/before' });
    await db.rows(`DELETE FROM "worktrees" WHERE "id" = $1`, [fixture.worktreeBefore]);
  },
};

export default step;
