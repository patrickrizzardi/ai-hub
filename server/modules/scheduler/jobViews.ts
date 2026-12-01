import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import type ScheduledJob from '../../database/models/ScheduledJob';
import type { ScheduledJobView, SkipWarning } from '../../../shared/validation/Scheduler';
import { countsOfJobs, NO_RUNS } from './counts';

/*
 * A job as the owner reads it: its row with its agent and project names, its counts, whether a run
 * is going and the warning a skipped run leaves. Read for many jobs at once: one query each for the
 * names, the counts, the running runs and the latest runs, however many jobs there are.
 */

interface NameRow {
  id: number;
  name: string;
}

const namesOf = async (
  table: 'agents' | 'projects',
  userId: number,
  ids: Array<number>,
): Promise<Map<number, string>> => {
  if (ids.length === 0) return new Map();
  const rows = await sequelize.query<NameRow>(
    `SELECT "id", "name" FROM "${table}" WHERE "userId" = :userId AND "id" IN (:ids)`,
    { replacements: { userId, ids }, type: QueryTypes.SELECT },
  );
  return new Map(rows.map((row) => [row.id, row.name]));
};

interface RunningRow {
  jobId: number;
  sessionId: string | null;
}

// The job's run that has not settled, one per job (the sweep never starts a second).
const runningOf = async (
  userId: number,
  jobIds: Array<number>,
): Promise<Map<number, string | null>> => {
  const rows = await sequelize.query<RunningRow>(
    `SELECT DISTINCT ON ("jobId") "jobId", "sessionId" FROM "scheduledRuns"
     WHERE "userId" = :userId AND "jobId" IN (:jobIds) AND "status" = 'ran' AND "settledAt" IS NULL
     ORDER BY "jobId", "id" DESC`,
    { replacements: { userId, jobIds }, type: QueryTypes.SELECT },
  );
  return new Map(rows.map((row) => [row.jobId, row.sessionId]));
};

interface WarningRow {
  jobId: number;
  runId: number;
  dueAt: Date;
  blockedByRunId: number | null;
  blockedBySessionId: string | null;
  blockedByStartedAt: Date | null;
  reason: string | null;
}

// The latest run of each job when it was skipped: the job's warning, until a later run replaces it.
const warningsOf = async (
  userId: number,
  jobIds: Array<number>,
): Promise<Map<number, SkipWarning>> => {
  const rows = await sequelize.query<WarningRow>(
    `SELECT "latest"."jobId", "latest"."id" AS "runId", "latest"."dueAt",
       "latest"."blockedByRunId", "blocker"."sessionId" AS "blockedBySessionId",
       "blocker"."startedAt" AS "blockedByStartedAt", "latest"."error" AS "reason"
     FROM (
       SELECT DISTINCT ON ("jobId") "id", "jobId", "dueAt", "status", "blockedByRunId", "error"
       FROM "scheduledRuns" WHERE "userId" = :userId AND "jobId" IN (:jobIds)
       ORDER BY "jobId", "id" DESC
     ) AS "latest"
     LEFT JOIN "scheduledRuns" AS "blocker" ON "blocker"."id" = "latest"."blockedByRunId"
     WHERE "latest"."status" = 'skipped'`,
    { replacements: { userId, jobIds }, type: QueryTypes.SELECT },
  );
  return new Map(
    rows.map((row) => [
      row.jobId,
      {
        runId: row.runId,
        dueAt: row.dueAt.toISOString(),
        blockedByRunId: row.blockedByRunId,
        blockedBySessionId: row.blockedBySessionId,
        blockedByStartedAt: row.blockedByStartedAt?.toISOString() ?? null,
        reason: row.reason,
      },
    ]),
  );
};

export const viewsOfJobs = async (
  userId: number,
  jobs: Array<ScheduledJob>,
): Promise<Array<ScheduledJobView>> => {
  if (jobs.length === 0) return [];
  const jobIds = jobs.map((job) => job.id);
  const [agents, projects, counts, running, warnings] = await Promise.all([
    namesOf('agents', userId, [...new Set(jobs.map((job) => job.agentId))]),
    namesOf('projects', userId, [
      ...new Set(jobs.flatMap((job) => (job.projectId === null ? [] : [job.projectId]))),
    ]),
    countsOfJobs(userId, jobIds),
    runningOf(userId, jobIds),
    warningsOf(userId, jobIds),
  ]);
  return jobs.map((job) => {
    const jobCounts = counts.get(job.id) ?? NO_RUNS;
    return {
      id: job.id,
      name: job.name,
      agentId: job.agentId,
      agentName: agents.get(job.agentId) ?? '',
      projectId: job.projectId,
      projectName: job.projectId === null ? null : (projects.get(job.projectId) ?? null),
      brief: job.brief,
      enabled: job.enabled,
      schedule: job.schedule,
      timeZone: job.timeZone,
      nextRunAt: job.nextRunAt?.toISOString() ?? null,
      finished:
        job.schedule.kind === 'once' &&
        !job.enabled &&
        job.nextRunAt === null &&
        jobCounts.runs > 0,
      running: running.has(job.id),
      runningSessionId: running.get(job.id) ?? null,
      warning: warnings.get(job.id) ?? null,
      counts: jobCounts,
      createdAt: job.createdAt.toISOString(),
      updatedAt: job.updatedAt.toISOString(),
    };
  });
};
