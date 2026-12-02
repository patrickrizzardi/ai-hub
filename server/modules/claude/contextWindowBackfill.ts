import { Op, QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import ScheduledRun from '../../database/models/ScheduledRun';
import { contextWindowOfModel } from './contextTracker';

/*
 * Corrects the context windows stored while the tracker took haiku for a 200k model (contextTracker.ts
 * contextWindowOfModel): a Haiku 5.5 session, whose window is 1M, was stored with 200k, so its
 * context read past 100%. Run by hand, through scripts/backfill-context-window.ts; it is a data
 * fix, not a migration, because it is repeatable, is aimed at one database by whoever runs it, and
 * judges rows against transcripts a fresh database does not have. It never writes a token count:
 * contextTokens and peakContextTokens are what the API reported and are left as they are.
 *
 * A session's window is judged by the model of the last assistant entry of its main transcript
 * (a synthetic entry, such as an interrupt notice, names no real model), and written only when it
 * differs from the stored one. A session with no such entry cannot be judged and is listed.
 *
 * A settled run's peak window is the window of its peak session: the session in the run's tree
 * whose contextTokens equal the run's peakContextTokens. peakContextAgentName is only a snapshot of
 * the agent's name at settle, so a renamed or deleted agent must not hide the session: the name
 * narrows the candidates only when several sessions share the peak's token count. It is written
 * only when that leaves exactly one session and its window could be judged; any other run is left
 * alone and listed with its reason.
 *
 * Everything happens in one transaction. A dry run (the default) does the same work and rolls the
 * transaction back, so nothing persists and what it prints is what apply would write. A session
 * update that finds its row changed since it was read (a live turn stored a fresh window) leaves
 * that row alone and lists it.
 */

export interface SessionWindowChange {
  id: string;
  agentName: string | null;
  tokens: number;
  model: string;
  oldWindow: number;
  newWindow: number;
}

export interface SessionWindowSkip {
  id: string;
  agentName: string | null;
  tokens: number;
  window: number;
  reason: string;
}

export interface RunWindowChange {
  id: number;
  jobName: string;
  agentName: string | null;
  tokens: number;
  peakSessionId: string;
  oldWindow: number | null;
  newWindow: number;
}

export interface RunWindowSkip {
  id: number;
  jobName: string;
  agentName: string | null;
  tokens: number;
  window: number | null;
  reason: string;
}

export interface Report {
  database: string;
  applied: boolean;
  sessionsExamined: number;
  sessionsAlreadyRight: number;
  sessionChanges: Array<SessionWindowChange>;
  sessionSkips: Array<SessionWindowSkip>;
  runsExamined: number;
  runsAlreadyRight: number;
  runChanges: Array<RunWindowChange>;
  runSkips: Array<RunWindowSkip>;
}

interface SessionRow {
  id: string;
  agentName: string | null;
  contextTokens: number;
  contextWindow: number;
  // null when the session has no non-synthetic main-transcript assistant entry
  model: string | null;
  hasEntry: boolean;
}

/*
 * Every session that stores a window, with the model of the last non-synthetic assistant entry of
 * its main transcript. The agent is joined with the user so another user's agent is never read.
 * O(sessions) lookups, each an index range scan of the session's transcript.
 */
const SESSIONS_SQL = `
SELECT "s"."id", "a"."name" AS "agentName", COALESCE("s"."contextTokens", 0) AS "contextTokens",
  "s"."contextWindow", "m"."model" AS "model", ("m"."id" IS NOT NULL) AS "hasEntry"
FROM "sessions" AS "s"
LEFT JOIN "agents" AS "a" ON "a"."id" = "s"."agentId" AND "a"."userId" = "s"."userId"
LEFT JOIN LATERAL (
  SELECT "id", "payload"->'message'->>'model' AS "model" FROM "sessionMessages"
  WHERE "sessionId" = "s"."id" AND "subpath" = '' AND "type" = 'assistant'
    AND COALESCE("payload"->'message'->>'model', '') <> '<synthetic>'
  ORDER BY "id" DESC LIMIT 1
) AS "m" ON true
WHERE "s"."contextWindow" IS NOT NULL
ORDER BY "s"."id"`;

// updatedAt doubles as the session's last-active time, so this is a raw update that leaves it be.
// The old window in the WHERE keeps one a live turn stored meanwhile; false when it did.
const writeSessionWindow = async (
  change: SessionWindowChange,
  transaction: Transaction,
): Promise<boolean> => {
  const [, count] = await sequelize.query(
    `UPDATE "sessions" SET "contextWindow" = :newWindow
     WHERE "id" = :id AND "contextWindow" = :oldWindow`,
    {
      replacements: { id: change.id, newWindow: change.newWindow, oldWindow: change.oldWindow },
      type: QueryTypes.UPDATE,
      transaction,
    },
  );
  return count === 1;
};

interface SessionsOutcome extends Pick<
  Report,
  'sessionsExamined' | 'sessionsAlreadyRight' | 'sessionChanges' | 'sessionSkips'
> {
  // the window each session's model gives, by session id, for the sessions that name one
  windowByModel: Map<string, number>;
}

const backfillSessions = async (transaction: Transaction): Promise<SessionsOutcome> => {
  const rows = await sequelize.query<SessionRow>(SESSIONS_SQL, {
    type: QueryTypes.SELECT,
    transaction,
  });
  const sessionChanges: Array<SessionWindowChange> = [];
  const sessionSkips: Array<SessionWindowSkip> = [];
  const windowByModel = new Map<string, number>();
  let sessionsAlreadyRight = 0;
  for (const { id, agentName, contextTokens, contextWindow, model, hasEntry } of rows) {
    const skip = (reason: string): void => {
      sessionSkips.push({ id, agentName, tokens: contextTokens, window: contextWindow, reason });
    };
    if (!hasEntry) {
      skip('no transcript entry');
    } else if (model === null || model === '') {
      skip('its last transcript entry names no model');
    } else {
      const newWindow = contextWindowOfModel(model);
      windowByModel.set(id, newWindow);
      const change = {
        id,
        agentName,
        tokens: contextTokens,
        model,
        oldWindow: contextWindow,
        newWindow,
      };
      if (newWindow === contextWindow) {
        sessionsAlreadyRight += 1;
      } else if (await writeSessionWindow(change, transaction)) {
        sessionChanges.push(change);
      } else {
        skip('changed since it was read');
      }
    }
  }
  return {
    sessionsExamined: rows.length,
    sessionsAlreadyRight,
    sessionChanges,
    sessionSkips,
    windowByModel,
  };
};

/*
 * Every settled run with a stored peak, paired with each session of its tree (the run's user's
 * only) whose contextTokens equal the peak, and whether that session's agent still has the peak's
 * agent name. The walk starts at the run's root session and follows parentSessionId; UNION ends a
 * cycle written in by hand.
 */
const PEAK_SESSIONS_SQL = `
WITH RECURSIVE "down" ("runId", "id") AS (
  SELECT "r"."id", "r"."sessionId" FROM "scheduledRuns" AS "r"
  JOIN "sessions" AS "root" ON "root"."id" = "r"."sessionId" AND "root"."userId" = "r"."userId"
  WHERE "r"."settledAt" IS NOT NULL AND "r"."peakContextTokens" IS NOT NULL
  UNION
  SELECT "down"."runId", "child"."id" FROM "sessions" AS "child"
  JOIN "down" ON "child"."parentSessionId" = "down"."id"
  JOIN "scheduledRuns" AS "r" ON "r"."id" = "down"."runId" AND "r"."userId" = "child"."userId"
)
SELECT "down"."runId", "s"."id" AS "sessionId",
  COALESCE("a"."name" = "r"."peakContextAgentName", false) AS "nameMatches"
FROM "down"
JOIN "scheduledRuns" AS "r" ON "r"."id" = "down"."runId"
JOIN "sessions" AS "s" ON "s"."id" = "down"."id"
LEFT JOIN "agents" AS "a" ON "a"."id" = "s"."agentId" AND "a"."userId" = "s"."userId"
WHERE "s"."contextTokens" = "r"."peakContextTokens"`;

const peakSessionsByRun = async (transaction: Transaction): Promise<Map<number, Array<string>>> => {
  const rows = await sequelize.query<{ runId: number; sessionId: string; nameMatches: boolean }>(
    PEAK_SESSIONS_SQL,
    { type: QueryTypes.SELECT, transaction },
  );
  const candidatesByRun = new Map<number, Array<{ sessionId: string; nameMatches: boolean }>>();
  for (const { runId, sessionId, nameMatches } of rows) {
    candidatesByRun.set(runId, [...(candidatesByRun.get(runId) ?? []), { sessionId, nameMatches }]);
  }
  const byRun = new Map<number, Array<string>>();
  for (const [runId, candidates] of candidatesByRun) {
    const namedAsPeak = candidates.filter(({ nameMatches }) => nameMatches);
    const narrowed = candidates.length > 1 && namedAsPeak.length > 0 ? namedAsPeak : candidates;
    byRun.set(
      runId,
      narrowed.map(({ sessionId }) => sessionId),
    );
  }
  return byRun;
};

const backfillRuns = async (
  transaction: Transaction,
  windowByModel: ReadonlyMap<string, number>,
): Promise<Pick<Report, 'runsExamined' | 'runsAlreadyRight' | 'runChanges' | 'runSkips'>> => {
  const runs = await ScheduledRun.findAll({
    where: { settledAt: { [Op.not]: null }, peakContextTokens: { [Op.not]: null } },
    order: [['id', 'ASC']],
    transaction,
  });
  const peakSessions = await peakSessionsByRun(transaction);
  const runChanges: Array<RunWindowChange> = [];
  const runSkips: Array<RunWindowSkip> = [];
  let runsAlreadyRight = 0;
  for (const run of runs) {
    const { id, jobName, peakContextTokens, peakContextWindow, peakContextAgentName } = run;
    const skip = (reason: string): void => {
      runSkips.push({
        id,
        jobName,
        agentName: peakContextAgentName,
        tokens: peakContextTokens ?? 0,
        window: peakContextWindow,
        reason,
      });
    };
    const candidates = peakSessions.get(id) ?? [];
    const [peakSessionId] = candidates;
    if (run.sessionId === null) {
      skip('its root session is gone');
    } else if (peakSessionId === undefined) {
      skip('no session of its tree has its peak context');
    } else if (candidates.length > 1) {
      skip(`${candidates.length} sessions of its tree have its peak context`);
    } else {
      const newWindow = windowByModel.get(peakSessionId);
      if (newWindow === undefined) {
        skip(`its peak session ${peakSessionId} has no model in its transcript to judge by`);
      } else if (newWindow === peakContextWindow) {
        runsAlreadyRight += 1;
      } else {
        await ScheduledRun.update(
          { peakContextWindow: newWindow },
          { where: { id }, transaction, silent: true },
        );
        runChanges.push({
          id,
          jobName,
          agentName: peakContextAgentName,
          tokens: peakContextTokens ?? 0,
          peakSessionId,
          oldWindow: peakContextWindow,
          newWindow,
        });
      }
    }
  }
  return { runsExamined: runs.length, runsAlreadyRight, runChanges, runSkips };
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
      const { windowByModel, ...sessions } = await backfillSessions(transaction);
      const runs = await backfillRuns(transaction, windowByModel);
      const report: Report = { database, applied: apply, ...sessions, ...runs };
      if (!apply) throw new DryRunRollback(report);
      return report;
    });
  } catch (error) {
    if (error instanceof DryRunRollback) return error.report;
    throw error;
  }
};

const percent = (tokens: number, window: number | null): string =>
  window === null || window === 0 ? 'n/a' : `${((tokens / window) * 100).toFixed(1)}%`;

const windowText = (tokens: number, window: number | null): string =>
  `window ${window ?? 'none'} (${percent(tokens, window)})`;

export const renderReport = (report: Report): string => {
  const verb = report.applied ? 'corrected' : 'to correct';
  const out: Array<string> = [
    report.applied ? 'APPLIED' : 'DRY RUN (nothing written)',
    `database ${report.database}`,
    '',
    `sessions ${report.sessionChanges.length} ${verb}`,
  ];
  for (const s of report.sessionChanges) {
    out.push(
      `  ${s.id}  ${s.agentName ?? 'no agent'}  ${s.model}  context ${s.tokens}  ${windowText(s.tokens, s.oldWindow)} -> ${windowText(s.tokens, s.newWindow)}`,
    );
  }
  out.push('', `sessions left alone ${report.sessionSkips.length}`);
  for (const s of report.sessionSkips) {
    out.push(
      `  ${s.id}  ${s.agentName ?? 'no agent'}  context ${s.tokens}  ${windowText(s.tokens, s.window)}: ${s.reason}`,
    );
  }
  out.push('', `runs ${report.runChanges.length} ${verb}`);
  for (const r of report.runChanges) {
    out.push(
      `  run ${r.id}  ${r.jobName}  ${r.agentName ?? 'no agent'}  peak ${r.tokens}  ${windowText(r.tokens, r.oldWindow)} -> ${windowText(r.tokens, r.newWindow)}  (peak session ${r.peakSessionId})`,
    );
  }
  out.push('', `runs left alone ${report.runSkips.length}`);
  for (const r of report.runSkips) {
    out.push(
      `  run ${r.id}  ${r.jobName}  ${r.agentName ?? 'no agent'}  peak ${r.tokens}  ${windowText(r.tokens, r.window)}: ${r.reason}`,
    );
  }
  out.push(
    '',
    'summary',
    `  sessions with a window ${report.sessionsExamined}: ${report.sessionChanges.length} ${verb}, ${report.sessionsAlreadyRight} already right, ${report.sessionSkips.length} left alone`,
    `  settled runs with a peak ${report.runsExamined}: ${report.runChanges.length} ${verb}, ${report.runsAlreadyRight} already right, ${report.runSkips.length} left alone`,
  );
  if (!report.applied) out.push('  to write what is printed above: run again with --apply');
  return out.join('\n');
};
