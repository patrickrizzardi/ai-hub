import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newProject, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 112 (ruleSyncFiles, ruleSyncProjects), over a user with a project holding a rule and a
 * card, and a second user with the same. High tier (migration; the keys decide which rules and cards
 * a sync record may name, and what a delete leaves behind: a record whose rule is gone must stay, so
 * the sync can delete the file). A pure add: no row is lost or rewritten, which the chain's judgement
 * of the up shows with no declaration here.
 */

const fixture = { user: 0, other: 0, project: 0, otherProject: 0, rule: 0, task: 0 };

const PATH = '.claude/rules/a.md';

const insertFile = async (
  q: Queries,
  fields: Record<string, unknown> = {},
): Promise<string | null> => {
  const row: Record<string, unknown> = {
    userId: fixture.user,
    projectId: fixture.project,
    path: PATH,
    ...fields,
  };
  const names = Object.keys(row);
  return q.refusal(
    `INSERT INTO "ruleSyncFiles" (${names.map((name) => `"${name}"`).join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
};

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'sync-owner');
    fixture.other = await newUser(db, 'sync-other');
    fixture.project = await newProject(db, fixture.user, 'Shop');
    fixture.otherProject = await newProject(db, fixture.other, 'Theirs');
    fixture.rule = await db.id(
      `INSERT INTO "rules" ("userId", "name", "description", "content", "trigger", "createdAt", "updatedAt")
       VALUES ($1, 'r', 'd', 'c', '{"by":"ALWAYS"}', now(), now())`,
      [fixture.user],
    );
    fixture.task = await db.id(
      `INSERT INTO "tasks" ("userId", "title") VALUES ($1, 'Rule sync conflict: r')`,
      [fixture.user],
    );
  },

  // Bug caught (data integrity): two records for one path of a project, or for one rule in a
  // project; a path outside the rules folder (the sync would write anywhere); a record of another
  // user's project; conflict details with no conflict kind; a deleted rule or card taking its
  // record with it (the file would then never be deleted); a deleted project leaving records and
  // its open sync branch behind.
  afterUp: async (db) => {
    await db.probe(async (q) => {
      expect(await insertFile(q, { ruleId: fixture.rule })).toBeNull();
      expect(await insertFile(q)).toBe('ruleSyncFiles_path_key');
      expect(await insertFile(q, { path: '.claude/rules/b.md', ruleId: fixture.rule })).toBe(
        'ruleSyncFiles_rule_key',
      );
      expect(await insertFile(q, { path: 'README.md' })).toBe('ruleSyncFiles_path_check');
      expect(await insertFile(q, { path: '../x.txt' })).toBe('ruleSyncFiles_path_check');
      expect(
        await insertFile(q, { path: '.claude/rules/c.md', projectId: fixture.otherProject }),
      ).toBe('ruleSyncFiles_project_fkey');
      expect(await insertFile(q, { path: '.claude/rules/d.md', conflictWithdrawn: true })).toBe(
        'ruleSyncFiles_conflict_check',
      );
      expect(await insertFile(q, { path: '.claude/rules/e.md', conflictKind: 'other' })).toBe(
        'ruleSyncFiles_conflictKind_check',
      );
      expect(
        await insertFile(q, {
          path: '.claude/rules/f.md',
          conflictKind: 'conflict',
          conflictTaskId: fixture.task,
        }),
      ).toBeNull();

      await q.rows(`DELETE FROM "rules" WHERE "id" = $1`, [fixture.rule]);
      await q.rows(`DELETE FROM "tasks" WHERE "id" = $1`, [fixture.task]);
      expect(
        await q.one(`SELECT "ruleId" FROM "ruleSyncFiles" WHERE "projectId" = $1 AND "path" = $2`, [
          fixture.project,
          PATH,
        ]),
      ).toEqual({ ruleId: null });
      expect(
        await q.one(
          `SELECT "conflictTaskId", "conflictKind" FROM "ruleSyncFiles"
            WHERE "projectId" = $1 AND "path" = '.claude/rules/f.md'`,
          [fixture.project],
        ),
      ).toEqual({ conflictTaskId: null, conflictKind: 'conflict' });

      await q.rows(
        `INSERT INTO "ruleSyncProjects" ("projectId", "userId", "branch", "prNumber")
         VALUES ($1, $2, 'hub/rules-sync-1', 3)`,
        [fixture.project, fixture.user],
      );
      expect(
        await q.refusal(
          `INSERT INTO "ruleSyncProjects" ("projectId", "userId", "branch") VALUES ($1, $2, 'x')`,
          [fixture.otherProject, fixture.user],
        ),
      ).toBe('ruleSyncProjects_project_fkey');
      await q.rows(`DELETE FROM "projects" WHERE "id" = $1`, [fixture.project]);
      expect(
        await q.count(`SELECT count(*)::int AS "n" FROM "ruleSyncFiles" WHERE "projectId" = $1`, [
          fixture.project,
        ]),
      ).toBe(0);
      expect(
        await q.count(
          `SELECT count(*)::int AS "n" FROM "ruleSyncProjects" WHERE "projectId" = $1`,
          [fixture.project],
        ),
      ).toBe(0);
    });
  },

  // Bug caught: a down that fails, or leaves a table behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."tables"
          WHERE "table_name" IN ('ruleSyncFiles', 'ruleSyncProjects')`,
      ),
    ).toBe(0);
  },
};

export default step;
