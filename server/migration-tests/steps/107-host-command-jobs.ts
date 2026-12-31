import { expect } from 'bun:test';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 107 (hostCommands.jobId, the name of a detached run's job on the server), over a user
 * with a running command and a detached pending one from before it. High tier (migration; data
 * integrity): the column is the only way to a detached run's result, so no existing row may change,
 * a job id may sit only on a detached row and be held by one row only, and the down may not leave a
 * pending row that nothing can collect.
 */

let userId = 0;
const JOB = '6f1c2f3e-5b7a-4c1e-9d2a-0a1b2c3d4e5f';

const insertCommand = (status: string, finishedAt: string, extra = ''): string =>
  `INSERT INTO "hostCommands" ("userId", "level", "command", "detached", "status", "finishedAt"${extra === '' ? '' : ', "jobId"'})
   VALUES ($1, 'admin', 'sleep 5', ${status === 'detachedPending' ? 'true' : 'false'}, '${status}', ${finishedAt}${extra})`;

const step: Step = {
  seed: async (db) => {
    userId = await newUser(db);
    await db.rows(insertCommand('running', 'NULL'), [userId]);
    await db.rows(insertCommand('detachedPending', 'NULL'), [userId]);
  },

  afterUp: async function highMigrationRewritesRowsOrGivesJobIdOrJobIdOnNonDetachedOrDuplicateJobId(
    db,
  ) {
    expect(
      await db.rows(
        `SELECT "status", "jobId" FROM "hostCommands" WHERE "userId" = $1 ORDER BY "id"`,
        [userId],
      ),
    ).toEqual([
      { status: 'running', jobId: null },
      { status: 'detachedPending', jobId: null },
    ]);
    await db.probe(async (probeQuery) => {
      expect(
        await probeQuery.refusal(insertCommand('detachedPending', 'NULL', `, '${JOB}'`), [userId]),
      ).toBeNull();
      expect(
        await probeQuery.refusal(insertCommand('detachedPending', 'NULL', `, '${JOB}'`), [userId]),
      ).toBe('hostCommands_jobId');
    });
    await db.probe(async (probeQuery) => {
      expect(
        await probeQuery.refusal(insertCommand('running', 'NULL', `, '${JOB}'`), [userId]),
      ).toBe('hostCommands_jobId_check');
    });
  },

  // A pending detached row with its job id: what the down must not leave behind.
  beforeDown: async (db) => {
    await db.rows(insertCommand('detachedPending', 'NULL', `, '${JOB}'`), [userId]);
  },

  afterDown: async function highDownLeavesDetachedRunPendingWithoutJobIdOrChangesNonPendingCommand(
    db,
  ) {
    expect(
      await db.rows(`SELECT "status" FROM "hostCommands" WHERE "userId" = $1 ORDER BY "id"`, [
        userId,
      ]),
    ).toEqual([{ status: 'running' }, { status: 'interrupted' }, { status: 'interrupted' }]);
    expect(
      await db.rows(
        `SELECT column_name FROM information_schema.columns
          WHERE table_name = 'hostCommands' AND column_name = 'jobId'`,
      ),
    ).toEqual([]);
  },
};

export default step;
