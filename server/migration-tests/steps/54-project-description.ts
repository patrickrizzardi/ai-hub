import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 54 (a project's description), over a user with a local project and a GitHub one.
 * Adds a column only, so it declares nothing.
 */

const fixture = { user: 0, projects: [] as Array<number> };

const descriptions = async (q: Queries): Promise<Array<unknown>> =>
  (
    await q.rows(`SELECT "description" FROM "projects" WHERE "userId" = $1 ORDER BY "id"`, [
      fixture.user,
    ])
  ).map((row) => row['description']);

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.projects = [
      await db.id(
        `INSERT INTO "projects" ("userId", "name", "workspacePath", "createdAt", "updatedAt")
         VALUES ($1, 'local', '/workspaces/local', now(), now())`,
        [fixture.user],
      ),
      await db.id(
        `INSERT INTO "projects" ("userId", "name", "githubUrl", "workspacePath", "status", "createdAt", "updatedAt")
         VALUES ($1, 'remote', 'https://github.com/acme/remote', '/workspaces/remote', 'ready', now(), now())`,
        [fixture.user],
      ),
    ];
  },

  // Bug caught: existing projects left with a NULL description (which the schema's string refuses
  // on every read), or a project created without one refused instead of taking ''.
  afterUp: async (db) => {
    expect(await descriptions(db)).toEqual(['', '']);
    await db.probe(async (q) => {
      await q.rows(
        `INSERT INTO "projects" ("userId", "name", "workspacePath", "createdAt", "updatedAt")
         VALUES ($1, 'new', '/workspaces/new', now(), now())`,
        [fixture.user],
      );
      expect(await descriptions(q)).toEqual(['', '', '']);
      expect(
        await q.refusal(`UPDATE "projects" SET "description" = NULL WHERE "id" = $1`, [
          fixture.projects[0],
        ]),
      ).not.toBeNull();
    });
  },

  // Bug caught: a rollback that leaves the column, or loses the projects with it.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
         WHERE table_name = 'projects' AND column_name = 'description'`,
      ),
    ).toBe(0);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "projects" WHERE "userId" = $1`, [
        fixture.user,
      ]),
    ).toBe(2);
  },
};

export default step;
