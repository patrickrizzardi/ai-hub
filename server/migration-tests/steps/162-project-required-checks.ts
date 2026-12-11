import { expect } from 'bun:test';
import type { Db, Queries } from '../db';
import { newProject, newUser } from '../seeds';
import type { Step } from '../step';

const fixture = { user: 0, other: 0, project: 0, otherProject: 0 };

const insertAttempt = async (
  q: Queries,
  fields: Record<string, unknown> = {},
): Promise<string | null> => {
  const row: Record<string, unknown> = {
    userId: fixture.user,
    projectId: fixture.project,
    branch: 'main',
    checkNames: JSON.stringify(['ci']),
    outcome: 'set',
    detail: 'read back',
    ...fields,
  };
  const names = Object.keys(row);
  return q.refusal(
    `INSERT INTO "projectRequiredChecks" (${names.map((name) => `"${name}"`).join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
};

const step: Step = {
  seed: async (db: Db) => {
    fixture.user = await newUser(db, 'required checks');
    fixture.other = await newUser(db, 'required checks other');
    fixture.project = await newProject(db, fixture.user, 'required checks project');
    fixture.otherProject = await newProject(db, fixture.other, 'required checks other project');
  },

  // Bug caught (data integrity): a second attempt row for one project (the key that makes "once per
  // manifest" hold), an outcome outside its set, an empty check set, another user's project, and
  // rows that outlive their project.
  afterUp: async (db: Db) => {
    await db.probe(async (q) => {
      expect(await insertAttempt(q)).toBeNull();
      expect(await insertAttempt(q)).toBe('projectRequiredChecks_pkey');
      expect(await insertAttempt(q, { projectId: fixture.otherProject })).toBe(
        'projectRequiredChecks_project_fkey',
      );
      expect(await insertAttempt(q, { outcome: 'pending' })).toBe(
        'projectRequiredChecks_outcome_check',
      );
      expect(await insertAttempt(q, { checkNames: '[]' })).toBe(
        'projectRequiredChecks_checkNames_check',
      );
      await q.rows(`DELETE FROM "projects" WHERE "id" = $1`, [fixture.project]);
      expect(
        await q.count(
          `SELECT count(*)::int AS "n" FROM "projectRequiredChecks" WHERE "userId" = $1`,
          [fixture.user],
        ),
      ).toBe(0);
    });
  },

  // Bug caught: a down that leaves the table behind.
  afterDown: async (db: Db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.tables WHERE table_name = 'projectRequiredChecks'`,
      ),
    ).toBe(0);
  },
};

export default step;
