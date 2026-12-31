import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newProject, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 75 (servicesSettings, serviceSettings, serviceInstances), over a user with a project.
 * High tier (migration; the instance table decides which container and which published port a
 * project's database is): the constraints are what keep one instance per service, version and
 * project, one instance per port, a failed instance's log lines with it, and a version that cannot
 * name another repository. The up changes nothing that exists, so it declares nothing.
 */

const fixture = { user: 0, project: 0 };

const errorOf = async (work: Promise<unknown>): Promise<string | null> =>
  work.then(
    () => null,
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );

const instance = async (q: Queries, fields: Record<string, unknown>): Promise<string | null> => {
  const row: Record<string, unknown> = {
    service: 'postgres',
    version: '18',
    port: 20_000,
    ...fields,
  };
  const names = Object.keys(row);
  return q.refusal(
    `INSERT INTO "serviceInstances" (${names.map((name) => `"${name}"`).join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
};

const setting = async (q: Queries, service: string, versions: unknown): Promise<string | null> =>
  q.refusal(`INSERT INTO "serviceSettings" ("service", "allowedVersions") VALUES ($1, $2)`, [
    service,
    versions,
  ]);

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.project = await newProject(db, fixture.user, 'Shop');
  },

  afterUp: async function highSettingsRowMissingOrDuplicatedOrInstanceAndPortRulesBroken(db) {
    expect(await db.one('SELECT "id", "idleMinutes" FROM "servicesSettings"')).toEqual({
      id: 1,
      idleMinutes: null,
    });
    expect(
      await db.one(
        `SELECT data_type AS "type", is_nullable AS "nullable", column_default AS "default"
           FROM information_schema.columns
          WHERE table_name = 'serviceInstances' AND column_name = 'wipedAt'`,
      ),
    ).toEqual({ type: 'timestamp with time zone', nullable: 'YES', default: null });
    expect(await db.refused('INSERT INTO "servicesSettings" ("id") VALUES (2)')).toBe(true);
    expect(await instance(db, { projectId: fixture.project })).toBeNull();
    expect(await instance(db, { service: 'mysql', version: '8.4', port: 20_001 })).toBeNull();
    await db.probe(async (q) => {
      expect([
        await instance(q, { projectId: fixture.project, port: 20_002 }),
        await instance(q, { service: 'mysql', version: '8.4', port: 20_003 }),
        await instance(q, { version: '17', port: 20_000 }),
        await instance(q, { version: '17', port: 80 }),
        await instance(q, { version: '17', port: 20_004, state: 'paused' }),
        await instance(q, { version: '17', port: 20_005, state: 'failed' }),
        await instance(q, { version: '17', port: 20_006, state: 'running', failure: 'x' }),
        await instance(q, { version: 'evil.io/postgres:17', port: 20_007 }),
        await instance(q, { version: '17@sha256:abc', port: 20_008 }),
        await instance(q, { service: 'Bad Name', port: 20_009 }),
        await setting(q, 'postgres', ['17', 'evil.io/x']),
        await setting(q, 'mysql', []),
        await setting(q, 'dragonfly', ['1.38.0', null]),
        await setting(q, 'postgres', ['17 18']),
        await setting(q, 'postgres', ['18', '17 16']),
        await setting(
          q,
          'mysql',
          Array.from({ length: 21 }, (_, i) => `8.${i}`),
        ),
        await instance(q, { version: '17', port: 1023 }),
        await instance(q, { version: '17', port: 65_536 }),
      ]).toEqual([
        'serviceInstances_service_version_project_key',
        'serviceInstances_service_version_project_key',
        'serviceInstances_port_key',
        'serviceInstances_port_check',
        'serviceInstances_state_check',
        'serviceInstances_failure_check',
        'serviceInstances_failure_check',
        'serviceInstances_version_check',
        'serviceInstances_version_check',
        'serviceInstances_service_check',
        'serviceSettings_allowedVersions_check',
        'serviceSettings_allowedVersions_check',
        'serviceSettings_allowedVersions_check',
        'serviceSettings_allowedVersions_check',
        'serviceSettings_allowedVersions_check',
        'serviceSettings_allowedVersions_check',
        'serviceInstances_port_check',
        'serviceInstances_port_check',
      ]);
    });
    await db.probe(async (q) => {
      expect([
        await setting(
          q,
          'mysql',
          Array.from({ length: 20 }, (_, i) => `8.${i}`),
        ),
        await instance(q, { version: '17', port: 1024 }),
        await instance(q, { version: '16', port: 65_535 }),
      ]).toEqual([null, null, null]);
    });
    expect(await setting(db, 'postgres', ['18', '17'])).toBeNull();
    expect(
      await instance(db, { version: '17', port: 20_010, state: 'failed', failure: 'line' }),
    ).toBeNull();
    await db.probe(async (q) => {
      await q.rows(`DELETE FROM "projects" WHERE "id" = $1`, [fixture.project]);
      expect(
        await q.count(
          `SELECT count(*)::int AS "n" FROM "serviceInstances" WHERE "projectId" = $1`,
          [fixture.project],
        ),
      ).toBe(0);
    });
  },

  beforeDown: async function highDownDropsRowOfPossiblyRunningContainerInsteadOfRefusingWithCount(
    db,
  ) {
    const live = await db.count(`SELECT count(*)::int AS "n" FROM "serviceInstances"`);
    expect(live).toBeGreaterThan(0);
    const refusal = `Cannot roll back migration 75: ${live} service ${live === 1 ? 'instance is' : 'instances are'} not stopped. Stop them with POST /api/v1/service-instances/:id/stop first, then roll back again, and only then deploy the older code.`;
    for (const [state, failure] of [
      ['running', null],
      ['starting', null],
      ['stopping', null],
      ['failed', 'the last start failed'],
    ] as const) {
      await db.rows(`UPDATE "serviceInstances" SET "state" = $1, "failure" = $2`, [state, failure]);
      expect([state, await errorOf(db.migrate('75-services', 'down'))]).toEqual([state, refusal]);
    }
    await db.rows(`UPDATE "serviceInstances" SET "state" = 'stopped', "failure" = NULL`);
  },

  afterDown: async function highRollbackLeavesTableBehind(db) {
    expect(
      await db.rows(
        `SELECT to_regclass('"servicesSettings"') AS "a", to_regclass('"serviceSettings"') AS "b",
                to_regclass('"serviceInstances"') AS "c"`,
      ),
    ).toEqual([{ a: null, b: null, c: null }]);
  },
};

export default step;
