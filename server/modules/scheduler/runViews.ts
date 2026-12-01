import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import type {
  JobStatsRow,
  ScheduledInboxState,
  ScheduledOutcome,
  ScheduledRunDetail,
  ScheduledRunPhase,
  ScheduledRunStatus,
  ScheduledRunView,
} from '../../../shared/validation/Scheduler';
import { COUNT_COLUMNS, countsOfRow } from './counts';
import type { CountsRow } from './counts';
import { treeTotals } from './treeTotals';

/*
 * How a run is read back: its row joined to its job's name, agent and project, with the dispatch
 * tree's figures live while the run has not settled and as written at settlement after. Every
 * read takes the user and filters on it, and binds every value.
 */

interface RunRow {
  id: number;
  // null once the job is deleted
  jobId: number | null;
  // the run's own copy of the names (r.*); shown* are what is read back, see SELECT_RUNS
  jobName: string;
  agentName: string;
  projectName: string | null;
  shownJobName: string;
  shownAgentName: string;
  shownProjectName: string | null;
  dueAt: Date;
  manual: boolean;
  status: ScheduledRunStatus;
  startedAt: Date | null;
  sessionId: string | null;
  settledAt: Date | null;
  outcome: ScheduledOutcome | null;
  assumptions: Array<string>;
  reply: string | null;
  error: string | null;
  agentCount: number | null;
  totalTokens: number | null;
  costMicros: number | null;
  peakContextTokens: number | null;
  peakContextWindow: number | null;
  peakContextAgentName: string | null;
  blockedByRunId: number | null;
  inboxState: ScheduledInboxState | null;
}

// The names are the job's, agent's and project's now while the job exists, and the run's own copy
// (taken when it was made, refreshed when the job was deleted) after.
const SELECT_RUNS = `
SELECT "r".*, COALESCE("j"."name", "r"."jobName") AS "shownJobName",
  COALESCE("a"."name", "r"."agentName") AS "shownAgentName",
  CASE WHEN "j"."id" IS NULL THEN "r"."projectName" ELSE "p"."name" END AS "shownProjectName"
FROM "scheduledRuns" AS "r"
LEFT JOIN "scheduledJobs" AS "j" ON "j"."id" = "r"."jobId" AND "j"."userId" = "r"."userId"
LEFT JOIN "agents" AS "a" ON "a"."id" = "j"."agentId" AND "a"."userId" = "j"."userId"
LEFT JOIN "projects" AS "p" ON "p"."id" = "j"."projectId" AND "p"."userId" = "j"."userId"`;

export interface RunFilter {
  ids?: Array<number>;
  jobId?: number;
  status?: ScheduledRunStatus;
  outcome?: ScheduledOutcome;
  since?: string;
  // runs with a smaller id than this one
  before?: number;
  inboxStates?: Array<ScheduledInboxState>;
  limit?: number;
}

// The rows matching the filter, newest first (by id, which follows the due order of one job).
const selectRows = async (userId: number, filter: RunFilter): Promise<Array<RunRow>> => {
  const where = ['"r"."userId" = :userId'];
  const replacements: Record<string, unknown> = { userId };
  const add = (clause: string, name: string, value: unknown): void => {
    where.push(clause);
    replacements[name] = value;
  };
  if (filter.ids !== undefined) add('"r"."id" IN (:ids)', 'ids', filter.ids);
  if (filter.jobId !== undefined) add('"r"."jobId" = :jobId', 'jobId', filter.jobId);
  if (filter.status !== undefined) add('"r"."status" = :status', 'status', filter.status);
  if (filter.outcome !== undefined) add('"r"."outcome" = :outcome', 'outcome', filter.outcome);
  if (filter.since !== undefined) add('"r"."dueAt" >= :since', 'since', filter.since);
  if (filter.before !== undefined) add('"r"."id" < :before', 'before', filter.before);
  if (filter.inboxStates !== undefined) {
    add('"r"."inboxState" IN (:inboxStates)', 'inboxStates', filter.inboxStates);
  }
  replacements['limit'] = filter.limit ?? 500;
  if (filter.ids?.length === 0) return [];
  return sequelize.query<RunRow>(
    `${SELECT_RUNS} WHERE ${where.join(' AND ')} ORDER BY "r"."id" DESC LIMIT :limit`,
    { replacements, type: QueryTypes.SELECT },
  );
};

const iso = (date: Date | null): string | null => (date === null ? null : date.toISOString());

const phaseOf = (row: RunRow): ScheduledRunPhase | null => {
  if (row.status !== 'ran') return null;
  if (row.settledAt !== null) return 'settled';
  return row.startedAt === null ? 'waiting' : 'running';
};

// The figures of the unsettled runs that have a session, read from the live tree in one query.
const liveFigures = async (userId: number, rows: Array<RunRow>): Promise<Array<RunRow>> => {
  const live = rows.filter(
    (row) => row.status === 'ran' && row.settledAt === null && row.sessionId !== null,
  );
  const totals = await treeTotals(
    userId,
    live.flatMap((row) => (row.sessionId === null ? [] : [row.sessionId])),
  );
  return rows.map((row) => {
    const found = row.sessionId === null ? undefined : totals.get(row.sessionId);
    return live.includes(row) && found !== undefined ? { ...row, ...found } : row;
  });
};

const toView = (row: RunRow): ScheduledRunView => ({
  id: row.id,
  jobId: row.jobId,
  jobName: row.shownJobName,
  dueAt: row.dueAt.toISOString(),
  manual: row.manual,
  status: row.status,
  phase: phaseOf(row),
  startedAt: iso(row.startedAt),
  durationMs:
    row.status === 'ran' && row.startedAt !== null && row.settledAt !== null
      ? row.settledAt.getTime() - row.startedAt.getTime()
      : null,
  settledAt: iso(row.settledAt),
  outcome: row.outcome,
  sessionId: row.sessionId,
  agentCount: row.agentCount,
  totalTokens: row.totalTokens,
  costMicros: row.costMicros,
  peakContextTokens: row.peakContextTokens,
  peakContextWindow: row.peakContextWindow,
  peakContextAgentName: row.peakContextAgentName,
  blockedByRunId: row.blockedByRunId,
  skipReason: row.status === 'skipped' ? row.error : null,
  inboxState: row.inboxState,
});

const toDetail = (row: RunRow): ScheduledRunDetail => ({
  ...toView(row),
  assumptions: row.assumptions,
  report: row.reply,
  // a skipped run's reason is `skipReason`; `error` is only why a run failed
  error: row.status === 'skipped' ? null : row.error,
  agentName: row.shownAgentName,
  projectName: row.shownProjectName,
});

// History rows: the runs matching the filter, newest first.
export const findRunViews = async (
  userId: number,
  filter: RunFilter,
): Promise<Array<ScheduledRunView>> =>
  (await liveFigures(userId, await selectRows(userId, filter))).map(toView);

// Runs whole (the report and assumptions too), newest first.
export const findRunDetails = async (
  userId: number,
  filter: RunFilter,
): Promise<Array<ScheduledRunDetail>> =>
  (await liveFigures(userId, await selectRows(userId, filter))).map(toDetail);

// The By job table: one row per job with a run in the range, by name; the runs of deleted jobs
// are one row per name, with a null jobId.
export const findJobStats = async (
  userId: number,
  since: string | undefined,
): Promise<Array<JobStatsRow>> => {
  const rows = await sequelize.query<CountsRow & { jobId: number | null; jobName: string }>(
    `SELECT "r"."jobId", COALESCE("j"."name", "r"."jobName") AS "jobName", ${COUNT_COLUMNS}
     FROM "scheduledRuns" AS "r"
     LEFT JOIN "scheduledJobs" AS "j" ON "j"."id" = "r"."jobId" AND "j"."userId" = "r"."userId"
     WHERE "r"."userId" = :userId ${since === undefined ? '' : 'AND "r"."dueAt" >= :since'}
     GROUP BY "r"."jobId", COALESCE("j"."name", "r"."jobName")
     ORDER BY COALESCE("j"."name", "r"."jobName"), "r"."jobId"`,
    { replacements: { userId, since }, type: QueryTypes.SELECT },
  );
  return rows.map((row) => ({
    jobId: row.jobId,
    jobName: row.jobName,
    counts: countsOfRow(row),
  }));
};
