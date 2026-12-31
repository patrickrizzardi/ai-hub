import { expect } from 'bun:test';
import type { Db, Queries } from '../db';
import type { Step } from '../step';
import { roleFixture } from './25-roles';

/*
 * Migration 31 (a project's clone status and failure), over the rows migration 25's step seeded.
 */

const owned = async (q: Queries, table: 'agents' | 'rules' | 'projects'): Promise<number> =>
  q.count(`SELECT count(*)::int AS "n" FROM "${table}" WHERE "userId" = ANY($1)`, [
    [roleFixture.userA, roleFixture.userB],
  ]);

const highStatusColumnWrongDefaultOrMigrationTouchesOtherData = async (db: Db): Promise<void> => {
  expect(
    await db.rows(`SELECT "status", "failure" FROM "projects" WHERE "id" = $1`, [
      roleFixture.project,
    ]),
  ).toEqual([{ status: 'ready', failure: null }]);
  expect(await owned(db, 'agents')).toBe(2);
  expect(await owned(db, 'rules')).toBe(2);
};

const step: Step = {
  afterUp: async (db) => {
    await highStatusColumnWrongDefaultOrMigrationTouchesOtherData(db);
    await db.probe(async function highInconsistentStatusAndFailureAccepted(q) {
      const set = async (status: string, failure: string | null): Promise<string | null> =>
        q.refusal(`UPDATE "projects" SET "status" = $1, "failure" = $2 WHERE "id" = $3`, [
          status,
          failure,
          roleFixture.project,
        ]);
      expect(await set('weird', null)).toBe('projects_status_check');
      expect(await set('failed', null)).toBe('projects_failure_check');
      expect(await set('ready', 'why')).toBe('projects_failure_check');
      expect(await set('failed', 'why')).toBeNull();
      expect(await set('ready', null)).toBeNull();
    });
  },

  afterDown: async function highDownFailsOrLeavesColumnsOrTouchesForeignData(db) {
    expect(
      await db.rows(
        `SELECT "column_name" FROM "information_schema"."columns"
         WHERE "table_name" = 'projects' AND "column_name" IN ('status', 'failure')`,
      ),
    ).toEqual([]);
    expect(await owned(db, 'agents')).toBe(2);
    expect(await owned(db, 'projects')).toBe(1);
  },
};

export default step;
