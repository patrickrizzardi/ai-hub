import { Op, QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import ScheduledRun from '../../database/models/ScheduledRun';
import { treeTotals } from '../scheduler/treeTotals';
import type { TreeTotals } from '../scheduler/treeTotals';
import { contextUsed, readingFromUsage } from './contextTracker';
import type { RequestUsage } from './contextTracker';

/*
 * Lowers the context sizes stored before the tracker read a request's last sampling iteration
 * (contextTracker.ts readingFromUsage): sessions.contextTokens was the cumulative top-level usage
 * of the turn's last call, which a server-side tool loop inflates past the window, and
 * scheduledRuns.peakContext* is a snapshot of the largest of those taken at settle. Run by hand,
 * through scripts/backfill-context-tokens.ts; it is a data fix, not a migration, because it is
 * repeatable, is aimed at one database by whoever runs it, and judges rows against transcripts a
 * fresh database does not have.
 *
 * A session's context is recomputed from the last assistant entry of its main transcript, which
 * the CLI stores with the final usage of that call (it merges the call's message_delta usage into
 * the message, iterations included), by the tracker's own rule. It is written only when it is
 * lower than the stored one: a higher or equal one is not an inflation this tool can mend, and a
 * session with no readable transcript entry cannot be judged. Both are listed, never written.
 * A settled run's peak is a snapshot taken at settle, while its sessions' contexts are overwritten
 * every turn, so a peak is recomputed (by treeTotals) only for a run whose tree holds a session this
 * backfill just lowered, and written only when that is lower. Any other run is left untouched: its
 * sessions may have run on, been compacted or been deleted since settle, which this tool cannot
 * tell from an inflation.
 *
 * Everything happens in one transaction, so treeTotals sees the session writes. A dry run (the
 * default) does the same work and rolls the transaction back, so nothing persists and the peaks it
 * prints are the ones apply would write. An update that finds its row changed since it was read
 * (a live turn stored a fresh context) leaves that row alone and lists it.
 */

export interface SessionChange {
  id: string;
  agentName: string | null;
  window: number;
  old: number;
  new: number;
}

export interface SessionSkip {
  id: string;
  agentName: string | null;
  window: number | null;
  old: number;
  // null when no reading could be made
  recomputed: number | null;
  reason: string;
}

export interface RunPeak {
  tokens: number | null;
  window: number | null;
  agentName: string | null;
}

export interface RunChange {
  id: number;
  jobName: string;
  old: RunPeak;
  new: RunPeak;
}

export interface Report {
  database: string;
  applied: boolean;
  sessionsExamined: number;
  sessionsEqual: number;
  sessionChanges: Array<SessionChange>;
  sessionSkips: Array<SessionSkip>;
  runsExamined: number;
  // settled runs whose tree holds no session this backfill lowered, so their peak is not read
  runsUntouched: number;
  runChanges: Array<RunChange>;
  // runs whose recomputed peak is above the stored one, or has no session with a reading
  runSkips: Array<{ id: number; jobName: string; old: RunPeak; new: RunPeak; reason: string }>;
}

interface SessionRow {
  id: string;
  agentName: string | null;
  contextTokens: number;
  contextWindow: number | null;
  usage: unknown;
  hasEntry: boolean;
}

type SessionOutcome =
  | { kind: 'lower'; recomputed: number }
  | { kind: 'equal' }
  | { kind: 'skip'; recomputed: number | null; reason: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isCount = (value: unknown): value is number => typeof value === 'number' && value >= 0;

const isOptionalCount = (value: unknown): boolean =>
  value === undefined || value === null || isCount(value);

// Validates the usage a transcript entry holds; null when it is not usage this tool can read.
const readUsage = (value: unknown): RequestUsage | null => {
  if (!isRecord(value) || !isCount(value['input_tokens'])) return null;
  const counts = ['cache_read_input_tokens', 'cache_creation_input_tokens', 'output_tokens'];
  if (!counts.every((key) => isOptionalCount(value[key]))) return null;
  const { iterations } = value;
  if (iterations !== undefined && iterations !== null) {
    if (!Array.isArray(iterations)) return null;
    const readable = iterations.every(
      (iteration) =>
        isRecord(iteration) &&
        typeof iteration['type'] === 'string' &&
        (iteration['type'] !== 'message' ||
          (isCount(iteration['input_tokens']) &&
            isCount(iteration['cache_read_input_tokens']) &&
            isCount(iteration['cache_creation_input_tokens']) &&
            isCount(iteration['output_tokens']))),
    );
    if (!readable) return null;
  }
  return value;
};

const ZERO_READING = { input: 0, cacheRead: 0, cacheCreation: 0, output: 0 };

// Judges one session: what its last transcript call says its context is, against the stored one.
export const judgeSession = (row: SessionRow): SessionOutcome => {
  if (!row.hasEntry) return { kind: 'skip', recomputed: null, reason: 'no transcript entry' };
  const usage = readUsage(row.usage);
  if (usage === null) {
    return {
      kind: 'skip',
      recomputed: null,
      reason: 'its last transcript entry has no readable usage',
    };
  }
  const recomputed = contextUsed(readingFromUsage(usage, ZERO_READING));
  if (recomputed < row.contextTokens) return { kind: 'lower', recomputed };
  if (recomputed === row.contextTokens) return { kind: 'equal' };
  return {
    kind: 'skip',
    recomputed,
    reason: 'the recomputed context is higher than the stored one',
  };
};

/*
 * Every session that stores a context, with the usage of the last non-synthetic assistant entry of
 * its main transcript (a synthetic entry, such as an interrupt notice, spent nothing and carries
 * zero counts). The agent is joined with the user so another user's agent is never read.
 * O(sessions) lookups, each an index range scan of the session's transcript.
 */
const SESSIONS_SQL = `
SELECT "s"."id", "a"."name" AS "agentName", "s"."contextTokens", "s"."contextWindow",
  "m"."usage" AS "usage", ("m"."usage" IS NOT NULL) AS "hasEntry"
FROM "sessions" AS "s"
LEFT JOIN "agents" AS "a" ON "a"."id" = "s"."agentId" AND "a"."userId" = "s"."userId"
LEFT JOIN LATERAL (
  SELECT "payload"->'message'->'usage' AS "usage" FROM "sessionMessages"
  WHERE "sessionId" = "s"."id" AND "subpath" = '' AND "type" = 'assistant'
    AND "payload"->'message'->'usage' IS NOT NULL
    AND COALESCE("payload"->'message'->>'model', '') <> '<synthetic>'
  ORDER BY "id" DESC LIMIT 1
) AS "m" ON true
WHERE "s"."contextTokens" IS NOT NULL
ORDER BY "s"."id"`;

const loadSessions = async (transaction: Transaction): Promise<Array<SessionRow>> =>
  sequelize.query<SessionRow>(SESSIONS_SQL, { type: QueryTypes.SELECT, transaction });

// updatedAt doubles as the session's last-active time, so this is a raw update that leaves it be.
// The old value in the WHERE keeps a context a live turn stored meanwhile; false when it did.
const writeSessionContext = async (
  change: SessionChange,
  transaction: Transaction,
): Promise<boolean> => {
  const [, count] = await sequelize.query(
    `UPDATE "sessions" SET "contextTokens" = :recomputed
     WHERE "id" = :id AND "contextTokens" = :old`,
    {
      replacements: { id: change.id, recomputed: change.new, old: change.old },
      type: QueryTypes.UPDATE,
      transaction,
    },
  );
  return count === 1;
};

const backfillSessions = async (
  transaction: Transaction,
): Promise<
  Pick<Report, 'sessionsExamined' | 'sessionsEqual' | 'sessionChanges' | 'sessionSkips'>
> => {
  const rows = await loadSessions(transaction);
  const sessionChanges: Array<SessionChange> = [];
  const sessionSkips: Array<SessionSkip> = [];
  let sessionsEqual = 0;
  for (const row of rows) {
    const outcome = judgeSession(row);
    const { id, agentName, contextTokens, contextWindow } = row;
    if (outcome.kind === 'equal') {
      sessionsEqual += 1;
    } else if (outcome.kind === 'skip') {
      sessionSkips.push({
        id,
        agentName,
        window: contextWindow,
        old: contextTokens,
        recomputed: outcome.recomputed,
        reason: outcome.reason,
      });
    } else {
      const change = {
        id,
        agentName,
        window: contextWindow ?? 0,
        old: contextTokens,
        new: outcome.recomputed,
      };
      if (await writeSessionContext(change, transaction)) {
        sessionChanges.push(change);
      } else {
        sessionSkips.push({
          id,
          agentName,
          window: contextWindow,
          old: contextTokens,
          recomputed: outcome.recomputed,
          reason: 'changed since it was read',
        });
      }
    }
  }
  return { sessionsExamined: rows.length, sessionsEqual, sessionChanges, sessionSkips };
};

// The roots, of the user's, whose tree holds one of the sessions. One recursive query for all roots.
const rootsHoldingAny = async (
  userId: number,
  rootIds: ReadonlyArray<string>,
  sessionIds: ReadonlyArray<string>,
  transaction: Transaction,
): Promise<Set<string>> => {
  if (rootIds.length === 0 || sessionIds.length === 0) return new Set();
  const rows = await sequelize.query<{ root: string }>(
    `WITH RECURSIVE "down" ("root", "id") AS (
       SELECT "id", "id" FROM "sessions" WHERE "id" IN (:rootIds) AND "userId" = :userId
       UNION
       SELECT "down"."root", "s"."id" FROM "sessions" AS "s"
       JOIN "down" ON "s"."parentSessionId" = "down"."id" AND "s"."userId" = :userId
     ) SELECT DISTINCT "root" FROM "down" WHERE "id" IN (:sessionIds)`,
    {
      replacements: { rootIds: [...rootIds], sessionIds: [...sessionIds], userId },
      type: QueryTypes.SELECT,
      transaction,
    },
  );
  return new Set(rows.map(({ root }) => root));
};

// Tree totals, keyed `userId:rootSessionId`, of the runs whose tree holds a lowered session.
const totalsOfAffectedRoots = async (
  runs: ReadonlyArray<ScheduledRun>,
  loweredSessionIds: ReadonlyArray<string>,
  transaction: Transaction,
): Promise<Map<string, TreeTotals>> => {
  const rootsByUser = new Map<number, Array<string>>();
  for (const { userId, sessionId } of runs) {
    if (sessionId !== null)
      {rootsByUser.set(userId, [...(rootsByUser.get(userId) ?? []), sessionId]);}
  }
  const totalsByRoot = new Map<string, TreeTotals>();
  for (const [userId, roots] of rootsByUser) {
    const affected = await rootsHoldingAny(userId, roots, loweredSessionIds, transaction);
    const totals = await treeTotals(userId, [...affected], transaction);
    for (const [root, rootTotals] of totals) totalsByRoot.set(`${userId}:${root}`, rootTotals);
  }
  return totalsByRoot;
};

// Recomputes the peak of each settled run with a stored peak whose tree holds a lowered session.
const backfillRuns = async (
  transaction: Transaction,
  loweredSessionIds: ReadonlyArray<string>,
): Promise<Pick<Report, 'runsExamined' | 'runsUntouched' | 'runChanges' | 'runSkips'>> => {
  const runs = await ScheduledRun.findAll({
    where: {
      settledAt: { [Op.not]: null },
      sessionId: { [Op.not]: null },
      peakContextTokens: { [Op.not]: null },
    },
    order: [['id', 'ASC']],
    transaction,
  });
  const totalsByRoot = await totalsOfAffectedRoots(runs, loweredSessionIds, transaction);
  const runChanges: Array<RunChange> = [];
  const runSkips: Report['runSkips'] = [];
  let runsUntouched = 0;
  for (const run of runs) {
    const { id, jobName, peakContextTokens } = run;
    const totals = totalsByRoot.get(`${run.userId}:${run.sessionId}`);
    if (totals === undefined) {
      runsUntouched += 1;
      continue;
    }
    const old: RunPeak = {
      tokens: peakContextTokens,
      window: run.peakContextWindow,
      agentName: run.peakContextAgentName,
    };
    const next: RunPeak = {
      tokens: totals.peakContextTokens,
      window: totals.peakContextWindow,
      agentName: totals.peakContextAgentName,
    };
    if (peakContextTokens === null || next.tokens === null) {
      runSkips.push({
        id,
        jobName,
        old,
        new: next,
        reason: 'no session of its tree has a context',
      });
    } else if (next.tokens < peakContextTokens) {
      await ScheduledRun.update(
        {
          peakContextTokens: next.tokens,
          peakContextWindow: next.window,
          peakContextAgentName: next.agentName,
        },
        { where: { id }, transaction, silent: true },
      );
      runChanges.push({ id, jobName, old, new: next });
    } else if (next.tokens > peakContextTokens) {
      runSkips.push({ id, jobName, old, new: next, reason: 'the recomputed peak is higher' });
    }
  }
  return { runsExamined: runs.length, runsUntouched, runChanges, runSkips };
};

// Thrown by a dry run to roll its transaction back; carries the report out.
class DryRunRollback extends Error {
  constructor(readonly report: Report) {
    super('dry run: rolled back');
  }
}

/**
 * Runs the backfill in one transaction: committed with `apply`, rolled back otherwise, so a dry run
 * reports exactly what apply would write and persists nothing.
 */
export const runBackfill = async (apply: boolean): Promise<Report> => {
  const { host } = sequelize.config;
  const database = `${sequelize.getDatabaseName()} on ${host ?? 'localhost'}`;
  try {
    return await sequelize.transaction(async (transaction) => {
      const sessions = await backfillSessions(transaction);
      const runs = await backfillRuns(
        transaction,
        sessions.sessionChanges.map(({ id }) => id),
      );
      const report: Report = { database, applied: apply, ...sessions, ...runs };
      if (!apply) throw new DryRunRollback(report);
      return report;
    });
  } catch (error) {
    if (error instanceof DryRunRollback) return error.report;
    throw error;
  }
};

const percent = (tokens: number | null, window: number | null): string =>
  tokens === null || window === null || window === 0
    ? 'n/a'
    : `${((tokens / window) * 100).toFixed(1)}%`;

const peakText = ({ tokens, window, agentName }: RunPeak): string =>
  `${tokens ?? 'none'} of ${window ?? 'none'} (${percent(tokens, window)}) ${agentName ?? 'no agent'}`;

export const renderReport = (report: Report): string => {
  const out: Array<string> = [
    report.applied ? 'APPLIED' : 'DRY RUN (nothing written)',
    `database ${report.database}`,
    '',
    `sessions ${report.sessionChanges.length} ${report.applied ? 'lowered' : 'to lower'}`,
  ];
  for (const s of report.sessionChanges) {
    out.push(
      `  ${s.id}  ${s.agentName ?? 'no agent'}  window ${s.window}  ${s.old} (${percent(s.old, s.window)}) -> ${s.new} (${percent(s.new, s.window)})`,
    );
  }
  out.push('', `sessions left alone ${report.sessionSkips.length}`);
  for (const s of report.sessionSkips) {
    const recomputed =
      s.recomputed === null
        ? ''
        : `, recomputed ${s.recomputed} (${percent(s.recomputed, s.window)})`;
    out.push(
      `  ${s.id}  ${s.agentName ?? 'no agent'}  window ${s.window ?? 'none'}  stored ${s.old} (${percent(s.old, s.window)})${recomputed}: ${s.reason}`,
    );
  }
  out.push('', `runs ${report.runChanges.length} ${report.applied ? 'lowered' : 'to lower'}`);
  for (const r of report.runChanges) {
    out.push(`  run ${r.id}  ${r.jobName}  ${peakText(r.old)} -> ${peakText(r.new)}`);
  }
  out.push('', `runs left alone and listed ${report.runSkips.length}`);
  for (const r of report.runSkips) {
    out.push(
      `  run ${r.id}  ${r.jobName}  stored ${peakText(r.old)}, recomputed ${peakText(r.new)}: ${r.reason}`,
    );
  }
  out.push(
    '',
    'summary',
    `  sessions with a context ${report.sessionsExamined}: ${report.sessionChanges.length} lowered, ${report.sessionsEqual} already right, ${report.sessionSkips.length} left alone`,
    `  settled runs with a peak ${report.runsExamined}: ${report.runChanges.length} lowered, ${report.runSkips.length} left alone and listed, ${report.runsUntouched} untouched (no lowered session in their tree)`,
  );
  if (!report.applied) out.push('  to write what is printed above: run again with --apply');
  return out.join('\n');
};
