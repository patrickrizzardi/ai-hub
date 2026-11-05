import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 74 (projects."hubCheckout"), over a user with a local project and a GitHub one, and a
 * project converted once it is up. Adds a column only, so it declares nothing.
 */

const fixture = { user: 0, converted: 0 };

const errorOf = async (work: Promise<unknown>): Promise<string | null> =>
  work.then(
    () => null,
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );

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

  // Bug caught: a rollback that drops the flag while folders are converted, so the older code
  // treats the hub's read-only checkouts as agents' workspaces, instead of refusing with how many.
  beforeDown: async (db) => {
    fixture.converted = await db.id(
      `INSERT INTO "projects" ("userId", "name", "workspacePath", "hubCheckout", "createdAt", "updatedAt")
       VALUES ($1, 'converted', '/workspaces/converted', true, now(), now())`,
      [fixture.user],
    );
    const converted = await db.count(
      `SELECT count(*)::int AS "n" FROM "projects" WHERE "hubCheckout"`,
    );
    // loaded here, not at the top: the migration's import connects the models (chain.migration.ts)
    const { downRefusal } = await import('../../database/migrations/74-project-hub-checkout');
    expect(await errorOf(db.migrate('74-project-hub-checkout', 'down'))).toBe(
      downRefusal(converted),
    );
    // the owner turns them back, as the refusal asks, so the down can run
    await db.rows(`UPDATE "projects" SET "hubCheckout" = false WHERE "hubCheckout"`);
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
    ).toBe(3);
  },
};

export default step;
