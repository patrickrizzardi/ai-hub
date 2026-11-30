import { expect } from 'bun:test';
import { newProject, newUser } from '../seeds';
import type { Queries } from '../db';
import type { Step } from '../step';

/*
 * Migration 140 (resourceSamples). High tier (migration; data integrity: the owner reads what ran
 * when the machine ran short from these rows). A pure add: no row is lost or rewritten, which the
 * chain's judgement of the up shows with no declaration here. The down drops the table with the
 * history in it, its documented effect.
 */

const fixture = { user: 0, project: 0 };

const MINUTE = '2026-11-30T12:00:00Z';

const insert = async (
  queries: Queries,
  fields: Record<string, unknown>,
): Promise<string | null> => {
  const row: Record<string, unknown> = { minute: MINUTE, samples: 12, ...fields };
  const names = Object.keys(row);
  return queries.refusal(
    `INSERT INTO "resourceSamples" (${names.map((name) => `"${name}"`).join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
};

const session = (fields: Record<string, unknown> = {}): Record<string, unknown> => ({
  scope: 'session',
  subjectId: '11111111-1111-4111-8111-111111111111',
  userId: fixture.user,
  projectId: fixture.project,
  cpuCores: 1.5,
  memoryBytes: 1000,
  memoryPeakBytes: 2000,
  ...fields,
});

const machine = (fields: Record<string, unknown> = {}): Record<string, unknown> => ({
  scope: 'machine',
  subjectId: '',
  cpuCores: 4,
  memoryBytes: 10_000,
  memoryPeakBytes: 12_000,
  capacityCores: 16,
  capacityMemoryBytes: 64_000,
  ...fields,
});

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.project = await newProject(db, fixture.user);
  },

  // Bug caught: a second row for one series in one minute; a machine row that belongs to a user or
  // has half its figures; a session or service row with no owner, no figures, or (a service) no
  // project, which no project's history could ever show; a negative figure; history that outlives
  // its project or user.
  afterUp: async (db) => {
    await db.probe(async (queries) => {
      expect(await insert(queries, session())).toBeNull();
      expect(await insert(queries, session())).toBe('resourceSamples_pkey');
      expect(
        await insert(queries, session({ projectId: null, subjectId: 'no-project' })),
      ).toBeNull();
      expect(await insert(queries, machine())).toBeNull();
      // a machine row of a minute /proc could not be read
      expect(
        await insert(
          queries,
          machine({
            minute: '2026-11-30T12:01:00Z',
            cpuCores: null,
            memoryBytes: null,
            memoryPeakBytes: null,
            capacityCores: null,
            capacityMemoryBytes: null,
          }),
        ),
      ).toBeNull();
      expect(
        await insert(queries, machine({ minute: '2026-11-30T12:02:00Z', userId: fixture.user })),
      ).toBe('resourceSamples_machine_check');
      expect(
        await insert(queries, machine({ minute: '2026-11-30T12:02:00Z', memoryBytes: null })),
      ).toBe('resourceSamples_machine_check');
      expect(await insert(queries, session({ subjectId: 'a', userId: null }))).toBe(
        'resourceSamples_series_check',
      );
      expect(await insert(queries, session({ subjectId: 'a', memoryPeakBytes: null }))).toBe(
        'resourceSamples_series_check',
      );
      expect(await insert(queries, session({ subjectId: 'a', cpuCores: -1 }))).toBe(
        'resourceSamples_cpuCores_check',
      );
      expect(
        await insert(
          queries,
          session({ scope: 'service', subjectId: '7', projectId: null, service: 'postgres' }),
        ),
      ).toBe('resourceSamples_service_project_check');
      expect(await insert(queries, session({ scope: 'other', subjectId: 'a' }))).toBe(
        'resourceSamples_scope_check',
      );
      expect(await insert(queries, session({ subjectId: 'a', samples: 0 }))).toBe(
        'resourceSamples_samples_check',
      );
    });

    await db.probe(async (queries) => {
      expect(await insert(queries, session())).toBeNull();
      expect(await insert(queries, machine())).toBeNull();
      await queries.rows(`DELETE FROM "projects" WHERE "id" = $1`, [fixture.project]);
      expect(
        await queries.count(
          `SELECT count(*)::int AS "n" FROM "resourceSamples" WHERE "scope" = 'session'`,
        ),
      ).toBe(0);
      expect(
        await queries.count(
          `SELECT count(*)::int AS "n" FROM "resourceSamples" WHERE "scope" = 'machine'`,
        ),
      ).toBe(1);
      const other = await newProject(queries, fixture.user, 'other');
      expect(await insert(queries, session({ projectId: other }))).toBeNull();
      await queries.rows(`DELETE FROM "users" WHERE "id" = $1`, [fixture.user]);
      expect(
        await queries.count(
          `SELECT count(*)::int AS "n" FROM "resourceSamples" WHERE "scope" = 'session'`,
        ),
      ).toBe(0);
    });
  },

  // Bug caught: a down that fails, or leaves the table behind.
  afterDown: async (db) => {
    expect(await db.rows(`SELECT to_regclass('"resourceSamples"') AS "t"`)).toEqual([{ t: null }]);
  },
};

export default step;
