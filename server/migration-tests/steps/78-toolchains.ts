import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 78 (toolchainSettings, toolchainVersions, projectToolchains), over a user with a
 * project. High tier (migration; a stored version becomes a folder name in the cache the sandbox
 * mounts, and a pick decides which installs a project's agents run). The up adds three tables and
 * changes nothing that exists, so it declares nothing.
 */

const fixture = { user: 0, project: 0 };

const version = async (q: Queries, toolchain: string, value: string): Promise<string | null> =>
  q.refusal(
    `INSERT INTO "toolchainVersions" ("toolchain", "version", "verified") VALUES ($1, $2, true)`,
    [toolchain, value],
  );

const pick = async (q: Queries, toolchain: string, value: string): Promise<string | null> =>
  q.refusal(
    `INSERT INTO "projectToolchains" ("projectId", "toolchain", "version") VALUES ($1, $2, $3)`,
    [fixture.project, toolchain, value],
  );

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.project = await db.id(
      `INSERT INTO "projects" ("userId", "name", "workspacePath", "createdAt", "updatedAt")
       VALUES ($1, 'Shop', $2, now(), now())`,
      [fixture.user, `/workspaces/${crypto.randomUUID()}`],
    );
  },

  // Bug caught: a stored version that is not one path segment (`..`, a slash, a leading dot) or
  // runs past 64 characters, which the cache would turn into a path outside its folder; Python's
  // `+` refused; a toolchain name outside the catalog's grammar; a version allowed twice; a pick of
  // a version that is not allowed, or picked twice; an allowed version removed while a project
  // picks it; a project deleted with its picks left behind; a new toolchain's switch not off.
  afterUp: async (db) => {
    expect(await version(db, 'node', '26.13.0')).toBeNull();
    expect(await version(db, 'python', '3.13.18+20261026')).toBeNull();
    expect(
      await db.one(
        `INSERT INTO "toolchainSettings" ("toolchain") VALUES ('node') RETURNING "enabled"`,
      ),
    ).toEqual({ enabled: false });
    await db.probe(async (q) => {
      expect([
        await version(q, 'node', '26.13.0'),
        await version(q, 'node', '..'),
        await version(q, 'node', '.hidden'),
        await version(q, 'node', '26/../../etc'),
        await version(q, 'node', `1${'0'.repeat(64)}`),
        await version(q, 'Node JS', '1.0.0'),
        await q.refusal(`INSERT INTO "toolchainSettings" ("toolchain") VALUES ('../x')`),
        await pick(q, 'node', '25.0.0'),
        await pick(q, 'go', '26.13.0'),
      ]).toEqual([
        'toolchainVersions_pkey',
        'toolchainVersions_version_check',
        'toolchainVersions_version_check',
        'toolchainVersions_version_check',
        'toolchainVersions_version_check',
        'toolchainVersions_toolchain_check',
        'toolchainSettings_toolchain_check',
        'projectToolchains_version_fkey',
        'projectToolchains_version_fkey',
      ]);
    });
    await db.probe(async (q) => {
      expect(await version(q, 'node', `1${'0'.repeat(63)}`)).toBeNull();
    });
    expect(await pick(db, 'node', '26.13.0')).toBeNull();
    expect(await pick(db, 'python', '3.13.18+20261026')).toBeNull();
    await db.probe(async (q) => {
      expect([
        await pick(q, 'node', '26.13.0'),
        await q.refusal(
          `DELETE FROM "toolchainVersions" WHERE "toolchain" = 'node' AND "version" = '26.13.0'`,
        ),
      ]).toEqual(['projectToolchains_pkey', 'projectToolchains_version_fkey']);
    });
    await db.probe(async (q) => {
      await q.rows(`DELETE FROM "projects" WHERE "id" = $1`, [fixture.project]);
      expect(
        await q.count(
          `SELECT count(*)::int AS "n" FROM "projectToolchains" WHERE "projectId" = $1`,
          [fixture.project],
        ),
      ).toBe(0);
    });
  },

  // Bug caught: a rollback that leaves a table behind.
  afterDown: async (db) => {
    expect(
      await db.rows(
        `SELECT to_regclass('"toolchainSettings"') AS "a", to_regclass('"toolchainVersions"') AS "b",
                to_regclass('"projectToolchains"') AS "c"`,
      ),
    ).toEqual([{ a: null, b: null, c: null }]);
  },
};

export default step;
