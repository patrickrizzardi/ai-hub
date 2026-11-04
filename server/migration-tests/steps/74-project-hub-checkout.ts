import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 74 (projects."hubCheckout"), over a user with a local project and a GitHub one. Adds a
 * column only, so it declares nothing.
 */

const fixture = { user: 0 };

const flags = async (q: Queries): Promise<Array<unknown>> =>
  (
    await q.rows(`SELECT "hubCheckout" FROM "projects" WHERE "userId" = $1 ORDER BY "id"`, [
      fixture.user,
    ])
  ).map((row) => row['hubCheckout']);

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    await db.rows(
      `INSERT INTO "projects" ("userId", "name", "workspacePath", "createdAt", "updatedAt")
       VALUES ($1, 'local', '/workspaces/local', now(), now())`,
      [fixture.user],
    );
    await db.rows(
      `INSERT INTO "projects" ("userId", "name", "githubUrl", "workspacePath", "status", "createdAt", "updatedAt")
       VALUES ($1, 'remote', 'https://github.com/acme/remote', '/workspaces/remote', 'ready', now(), now())`,
      [fixture.user],
    );
  },

  // Bug caught: a project from before the migration counted as converted (its agent-written folder
  // then trusted as the hub's checkout), or a NULL flag that the model's boolean refuses on read.
  afterUp: async (db) => {
    expect(await flags(db)).toEqual([false, false]);
    expect(
      await db.refusal(`UPDATE "projects" SET "hubCheckout" = NULL WHERE "userId" = $1`, [
        fixture.user,
      ]),
    ).not.toBeNull();
  },

  // Bug caught: a rollback that leaves the column, or loses the projects with it.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
         WHERE table_name = 'projects' AND column_name = 'hubCheckout'`,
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
