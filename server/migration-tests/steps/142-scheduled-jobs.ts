import { expect } from 'bun:test';
import { randomUUID } from 'node:crypto';
import type { Queries } from '../db';
import { newAgent, newProject, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 142 (scheduledJobs, scheduledRuns), over a user with an agent and a project and a
 * second user with the same. High tier (migration; the keys keep one user's job off another's agent
 * and project, the checks keep a skipped or missed run from claiming a session or an Inbox item, an
 * Inbox item from a quiet outcome, and a settled run from having no outcome; a deleted job leaves
 * its runs, with their own copy of the names, and a deleted user takes them). A pure add: no row
 * is lost or rewritten, which the chain's judgement of the up shows with no declaration here.
 */

const fixture = { user: 0, other: 0, agent: 0, otherAgent: 0, project: 0, otherProject: 0 };

const insert = async (
  q: Queries,
  table: string,
  row: Record<string, unknown>,
): Promise<string | null> => {
  const names = Object.keys(row);
  return q.refusal(
    `INSERT INTO "${table}" (${names.map((name) => `"${name}"`).join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
};

const job = (fields: Record<string, unknown> = {}): Record<string, unknown> => ({
  userId: fixture.user,
  name: 'Nightly check',
  agentId: fixture.agent,
  projectId: fixture.project,
  brief: 'Look for stale branches',
  schedule: JSON.stringify({ kind: 'daily', time: '09:00' }),
  timeZone: 'Europe/London',
  ...fields,
});

const NOW = '2026-11-30T09:00:00Z';

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.other = await newUser(db, 'other');
    fixture.agent = await newAgent(db, fixture.user, 'Scout');
    fixture.otherAgent = await newAgent(db, fixture.other, 'Theirs');
    fixture.project = await newProject(db, fixture.user, 'Shop');
    fixture.otherProject = await newProject(db, fixture.other, 'Theirs');
  },

  // Bug caught (data integrity): a job naming another user's agent or project, an empty name or
  // brief, a schedule of an unknown kind, a skipped or missed run holding a session or an
  // outcome, a quiet outcome in the Inbox, a settled run with no outcome, a session on two runs,
  // a deleted job losing its runs (they stay, jobId null, owner and names kept), a deleted agent
  // leaving its job behind, and a deleted user leaving runs behind.
  afterUp: async (db) => {
    await db.probe(async (q) => {
      expect(await insert(q, 'scheduledJobs', job())).toBeNull();
      expect(await insert(q, 'scheduledJobs', job({ agentId: fixture.otherAgent }))).toBe(
        'scheduledJobs_agent_fkey',
      );
      expect(await insert(q, 'scheduledJobs', job({ projectId: fixture.otherProject }))).toBe(
        'scheduledJobs_project_fkey',
      );
      expect(await insert(q, 'scheduledJobs', job({ name: '' }))).toBe('scheduledJobs_name_check');
      expect(await insert(q, 'scheduledJobs', job({ brief: '' }))).toBe(
        'scheduledJobs_brief_check',
      );
      expect(
        await insert(q, 'scheduledJobs', job({ schedule: JSON.stringify({ kind: 'yearly' }) })),
      ).toBe('scheduledJobs_schedule_check');
      expect(await insert(q, 'scheduledJobs', job({ projectId: null }))).toBeNull();

      const jobId = Number(
        (
          await q.one(
            `SELECT "id" FROM "scheduledJobs" WHERE "userId" = $1 ORDER BY "id" LIMIT 1`,
            [fixture.user],
          )
        )['id'],
      );
      const run = (fields: Record<string, unknown> = {}): Record<string, unknown> => ({
        jobId,
        userId: fixture.user,
        jobName: 'Nightly check',
        agentName: 'Scout',
        projectName: 'Shop',
        dueAt: NOW,
        status: 'ran',
        ...fields,
      });
      const session = randomUUID();
      expect(
        await insert(q, 'scheduledRuns', run({ startedAt: NOW, sessionId: session })),
      ).toBeNull();
      expect(await insert(q, 'scheduledRuns', run({ startedAt: NOW, sessionId: session }))).toBe(
        'scheduledRuns_sessionId_key',
      );
      expect(await insert(q, 'scheduledRuns', run({ jobId, userId: fixture.other }))).toBe(
        'scheduledRuns_job_fkey',
      );
      expect(await insert(q, 'scheduledRuns', run({ status: 'queued', settledAt: NOW }))).toBe(
        'scheduledRuns_status_check',
      );
      expect(
        await insert(q, 'scheduledRuns', run({ status: 'missed', settledAt: NOW })),
      ).toBeNull();
      expect(await insert(q, 'scheduledRuns', run({ status: 'missed' }))).toBe(
        'scheduledRuns_skipped_missed_check',
      );
      expect(
        await insert(
          q,
          'scheduledRuns',
          run({ status: 'skipped', settledAt: NOW, sessionId: randomUUID() }),
        ),
      ).toBe('scheduledRuns_skipped_missed_check');
      expect(
        await insert(
          q,
          'scheduledRuns',
          run({ status: 'skipped', settledAt: NOW, inboxState: 'open' }),
        ),
      ).toBe('scheduledRuns_skipped_missed_check');
      // a settled run needs its outcome; a quiet outcome never reaches the Inbox
      expect(await insert(q, 'scheduledRuns', run({ settledAt: NOW }))).toBe(
        'scheduledRuns_settled_outcome_check',
      );
      expect(
        await insert(
          q,
          'scheduledRuns',
          run({ settledAt: NOW, outcome: 'nothingFound', inboxState: 'open' }),
        ),
      ).toBe('scheduledRuns_inbox_outcome_check');
      expect(
        await insert(
          q,
          'scheduledRuns',
          run({ settledAt: NOW, outcome: 'madeChanges', inboxState: 'open' }),
        ),
      ).toBeNull();
      expect(await insert(q, 'scheduledRuns', run({ settledAt: NOW, outcome: 'guessed' }))).toBe(
        'scheduledRuns_outcome_check',
      );

      expect(await insert(q, 'scheduledRuns', run({ jobName: '' }))).toBe(
        'scheduledRuns_jobName_check',
      );

      // deleting the job keeps its history: the jobId is set null, the owner and names stay
      const before = await q.count(
        `SELECT count(*)::int AS "n" FROM "scheduledRuns" WHERE "jobId" = $1`,
        [jobId],
      );
      expect(before).toBeGreaterThan(0);
      await q.rows(`DELETE FROM "scheduledJobs" WHERE "id" = $1`, [jobId]);
      expect(
        await q.count(`SELECT count(*)::int AS "n" FROM "scheduledRuns" WHERE "jobId" = $1`, [
          jobId,
        ]),
      ).toBe(0);
      expect(
        await q.count(
          `SELECT count(*)::int AS "n" FROM "scheduledRuns"
            WHERE "jobId" IS NULL AND "userId" = $1 AND "jobName" = 'Nightly check'
              AND "agentName" = 'Scout' AND "projectName" = 'Shop'`,
          [fixture.user],
        ),
      ).toBe(before);
    });
    // a deleted agent deletes its job; the job's runs stay
    await db.probe(async (q) => {
      expect(await insert(q, 'scheduledJobs', job())).toBeNull();
      const jobId = Number(
        (
          await q.one(
            `SELECT "id" FROM "scheduledJobs" WHERE "agentId" = $1 ORDER BY "id" DESC LIMIT 1`,
            [fixture.agent],
          )
        )['id'],
      );
      expect(
        await insert(q, 'scheduledRuns', {
          jobId,
          userId: fixture.user,
          jobName: 'Nightly check',
          agentName: 'Scout',
          dueAt: NOW,
          status: 'missed',
          settledAt: NOW,
        }),
      ).toBeNull();
      await q.rows(`DELETE FROM "agents" WHERE "id" = $1`, [fixture.agent]);
      expect(
        await q.count(`SELECT count(*)::int AS "n" FROM "scheduledJobs" WHERE "agentId" = $1`, [
          fixture.agent,
        ]),
      ).toBe(0);
      expect(
        await q.count(
          `SELECT count(*)::int AS "n" FROM "scheduledRuns"
            WHERE "jobId" IS NULL AND "userId" = $1 AND "status" = 'missed'`,
          [fixture.user],
        ),
      ).toBeGreaterThan(0);
    });
    // a deleted user takes the runs, which no longer reach it through a job
    await db.probe(async (q) => {
      expect(await insert(q, 'scheduledJobs', job())).toBeNull();
      const jobId = Number(
        (
          await q.one(
            `SELECT "id" FROM "scheduledJobs" WHERE "userId" = $1 ORDER BY "id" DESC LIMIT 1`,
            [fixture.user],
          )
        )['id'],
      );
      expect(
        await insert(q, 'scheduledRuns', {
          jobId,
          userId: fixture.user,
          jobName: 'Nightly check',
          agentName: 'Scout',
          dueAt: NOW,
          status: 'missed',
          settledAt: NOW,
        }),
      ).toBeNull();
      await q.rows(`DELETE FROM "scheduledJobs" WHERE "id" = $1`, [jobId]);
      await q.rows(`DELETE FROM "users" WHERE "id" = $1`, [fixture.user]);
      expect(
        await q.count(`SELECT count(*)::int AS "n" FROM "scheduledRuns" WHERE "userId" = $1`, [
          fixture.user,
        ]),
      ).toBe(0);
    });
  },

  // Bug caught: a down that fails, or leaves a table behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."tables"
          WHERE "table_name" IN ('scheduledJobs', 'scheduledRuns')`,
      ),
    ).toBe(0);
  },
};

export default step;
