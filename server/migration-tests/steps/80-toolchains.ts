import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newProject, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 80 (toolchainSettings, toolchainVersions, projectToolchains), over a user with a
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
    fixture.project = await newProject(db, fixture.user, 'Shop');
  },

  afterUp: async function highVersionEscapesCacheFolderOrToolchainGrammarOrDuplicateOrBadPick(db) {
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

  afterDown: async function highRollbackLeavesTableBehind(db) {
    expect(
      await db.rows(
        `SELECT to_regclass('"toolchainSettings"') AS "a", to_regclass('"toolchainVersions"') AS "b",
                to_regclass('"projectToolchains"') AS "c"`,
      ),
    ).toEqual([{ a: null, b: null, c: null }]);
  },
};

export default step;
