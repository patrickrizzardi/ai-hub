import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { runErrorKindMeanings, runErrorKinds, runOutcomes } from '../../../shared/validation/Run';
import type { RunErrorKind, RunOutcome } from '../../../shared/validation/Run';
import { NO_RESULT_MEANING, terminalReasonMeanings } from '../../../shared/validation/UsageTabs';
import type {
  ReliabilityFigures,
  ReliabilityRow,
  ReliabilityRun,
  UsageReliability,
} from '../../../shared/validation/UsageTabs';
import { PLACE_COLUMNS, cardOf, placeWith, placeOf } from './attribution';
import type { PlaceColumns } from './attribution';
import type { Bounds, Span } from './range';
import { rangeOf } from './range';
import {
  RUN_ACCOUNT,
  RUN_RESULT,
  SPAN_ACCOUNT,
  count,
  spanBinds,
  spreadColumns,
  spreadOf,
} from './sql';
import type { SpreadColumns } from './sql';

/*
 * The Usage page's Reliability tab (shared/validation/UsageTabs.ts UsageReliability): how the runs
 * (the runs table) that started in the range on the account ended, per agent, by error kind and by
 * the terminal reason of their last result. Each table is one GROUP BY over "hr".
 */

/*
 * "hr": the user's runs that started in the span on the account (sql.ts RUN_ACCOUNT), with their
 * agent (null with none, or another user's), how long each ran in seconds (null while open), and
 * the terminal reason of its last result. Binds as IN_SPAN's.
 */
const HUB_RUNS = `RECURSIVE "hr" AS (
  SELECT r."id", r."sessionId", r."startedAt", r."endedAt", r."outcome", r."errorKind", r."error",
         ag."id" AS "agentId", ag."name" AS "agentName",
         extract(epoch FROM r."endedAt" - r."startedAt")::float8 AS "secs",
         w."terminalReason", w."accountId" IS NOT NULL AS "hasResult"
    FROM "runs" r
    JOIN "sessions" s ON s."id" = r."sessionId"
    LEFT JOIN "agents" ag ON ag."id" = s."agentId" AND ag."userId" = $1
    ${RUN_RESULT}
   WHERE r."userId" = $1
     AND ($2::timestamptz IS NULL OR r."startedAt" >= $2::timestamptz)
     AND r."startedAt" < $3::timestamptz
     AND ${RUN_ACCOUNT} = ${SPAN_ACCOUNT})`;

// A column per outcome, counting the runs that ended that way.
const OUTCOME_COUNTS = runOutcomes
  .map((outcome) => `count(*) FILTER (WHERE "outcome" = '${outcome}') AS "${outcome}"`)
  .join(', ');

type FiguresSql = SpreadColumns<'secs'> &
  Record<RunOutcome, string> & {
    agentId: string | null;
    agentName: string | null;
    // 0 for an agent's row (agentId null: sessions with no agent), 1 for every run
    whole: number;
    runs: string;
    running: string;
    errorKind: RunErrorKind | null;
    kinds: string | null;
  };

// The figures per agent and over every run (sql "whole" 1), with each agent's main error kind.
const figures = async (
  userId: number,
  bounds: Bounds,
  span: Bounds | Span,
): Promise<Array<FiguresSql>> =>
  sequelize.query<FiguresSql>(
    `WITH ${HUB_RUNS},
       "g" AS (
         SELECT "agentId", GROUPING("agentId") AS "whole", max("agentName") AS "agentName",
                count(*) AS "runs", count(*) FILTER (WHERE "outcome" IS NULL) AS "running",
                ${OUTCOME_COUNTS},
                ${spreadColumns('"secs"', 'secs', '"outcome" IS NOT NULL')}
           FROM "hr" GROUP BY GROUPING SETS (("agentId"), ())),
       "k" AS (
         SELECT "agentId", "errorKind", count(*) AS "n" FROM "hr"
          WHERE "outcome" IN ('failed', 'stalled') AND "errorKind" IS NOT NULL
          GROUP BY 1, 2),
       "main" AS (
         SELECT DISTINCT ON ("agentId") "agentId", "errorKind",
                count(*) OVER (PARTITION BY "agentId") AS "kinds"
           FROM "k"
          ORDER BY "agentId", "n" DESC, array_position($5::text[], "errorKind"))
     SELECT g.*, "main"."errorKind", "main"."kinds"
       FROM "g"
       LEFT JOIN "main" ON "main"."agentId" IS NOT DISTINCT FROM g."agentId" AND g."whole" = 0`,
    {
      bind: [...spanBinds(userId, bounds, span), [...runErrorKinds]],
      type: QueryTypes.SELECT,
    },
  );

const rate = (part: number, whole: number): number | null => (whole === 0 ? null : part / whole);

// A group with no run: what figuresOf reads when a group has no row.
const NO_RUNS: FiguresSql = {
  agentId: null,
  agentName: null,
  whole: 0,
  runs: '0',
  running: '0',
  finished: '0',
  failed: '0',
  stalled: '0',
  stopped: '0',
  interrupted: '0',
  errorKind: null,
  kinds: null,
  secsAvg: null,
  secsMed: null,
  secsP95: null,
};

const figuresOf = (row: FiguresSql = NO_RUNS): ReliabilityFigures => {
  const finished = count(row.finished);
  const failed = count(row.failed);
  const stalled = count(row.stalled);
  const stopped = count(row.stopped);
  const interrupted = count(row.interrupted);
  const ended = finished + failed + stalled + stopped + interrupted;
  return {
    runs: count(row.runs),
    finished,
    failed,
    stalled,
    stopped,
    interrupted,
    running: count(row.running),
    errorRate: rate(failed + stalled, ended),
    stopRate: rate(stopped + interrupted, ended),
    runSecs: spreadOf(row, 'secs'),
    errorKind: row.errorKind,
    otherKinds: Math.max(0, count(row.kinds) - 1),
  };
};

interface KindSql {
  kind: RunErrorKind | null;
  runs: string;
  agents: Array<string> | null;
  lastAt: Date;
}

interface TerminalSql {
  reason: string | null;
  hasResult: boolean;
  runs: string;
  agents: string;
}

// The error kinds and the terminal reasons of the range's runs.
const tables = async (
  userId: number,
  bounds: Bounds,
): Promise<[Array<KindSql>, Array<TerminalSql>]> =>
  Promise.all([
    sequelize.query<KindSql>(
      `WITH ${HUB_RUNS}
       SELECT "errorKind" AS "kind", count(*) AS "runs",
              array_agg(DISTINCT "agentName") FILTER (WHERE "agentName" IS NOT NULL) AS "agents",
              max("startedAt") AS "lastAt"
         FROM "hr" WHERE "outcome" IN ('failed', 'stalled')
        GROUP BY 1
        ORDER BY count(*) DESC, "errorKind" NULLS LAST`,
      { bind: spanBinds(userId, bounds), type: QueryTypes.SELECT },
    ),
    sequelize.query<TerminalSql>(
      `WITH ${HUB_RUNS}
       SELECT "terminalReason" AS "reason", "hasResult", count(*) AS "runs",
              count(DISTINCT "agentId") AS "agents"
         FROM "hr" WHERE "outcome" IS NOT NULL
        GROUP BY 1, 2
        ORDER BY count(*) DESC, "terminalReason" NULLS LAST, "hasResult" DESC`,
      { bind: spanBinds(userId, bounds), type: QueryTypes.SELECT },
    ),
  ]);

const UNFINISHED_SHOWN = 200;

interface UnfinishedSql extends PlaceColumns {
  agentId: string | null;
  startedAt: Date;
  endedAt: Date;
  outcome: RunOutcome;
  errorKind: RunErrorKind | null;
  error: string | null;
  total: string;
}

// The runs that ended other than finished, newest first, with where each ran.
const unfinishedOf = async (
  userId: number,
  bounds: Bounds,
): Promise<{ runs: Array<ReliabilityRun>; more: number }> => {
  const rows = await sequelize.query<UnfinishedSql>(
    `WITH ${HUB_RUNS},
       "page" AS (
         SELECT "id", "sessionId", "agentId", "startedAt", "endedAt", "outcome", "errorKind",
                "error", count(*) OVER () AS "total"
           FROM "hr" WHERE "outcome" IS NOT NULL AND "outcome" <> 'finished'
          ORDER BY "startedAt" DESC, "id" DESC LIMIT $5),
       ${placeWith('"page"')}
     SELECT p.*, ${PLACE_COLUMNS}
       FROM "page" p
       JOIN "root" ON "root"."start" = p."sessionId"
       ${cardOf('p."sessionId"')}
      ORDER BY p."startedAt" DESC, p."id" DESC`,
    { bind: [...spanBinds(userId, bounds), UNFINISHED_SHOWN], type: QueryTypes.SELECT },
  );
  const total = rows[0] === undefined ? 0 : Number(rows[0].total);
  return {
    more: total - rows.length,
    runs: rows.map((row) => ({
      agentId: row.agentId === null ? null : Number(row.agentId),
      startedAt: row.startedAt.toISOString(),
      endedAt: row.endedAt.toISOString(),
      outcome: row.outcome,
      errorKind: row.errorKind,
      error: row.error,
      place: placeOf(row),
    })),
  };
};

/** The Reliability tab over the range. */
export const usageReliability = async (
  userId: number,
  bounds: Bounds,
): Promise<UsageReliability> => {
  const [groups, before, [kinds, terminals], unfinished] = await Promise.all([
    figures(userId, bounds, bounds),
    bounds.previous === null ? null : figures(userId, bounds, bounds.previous),
    tables(userId, bounds),
    unfinishedOf(userId, bounds),
  ]);
  const wholeOf = (rows: Array<FiguresSql>): FiguresSql | undefined =>
    rows.find((row) => Number(row.whole) === 1);
  const now = figuresOf(wholeOf(groups));
  const then = before === null ? null : figuresOf(wholeOf(before));
  const ended = (f: ReliabilityFigures): number => f.runs - f.running;
  const rows: Array<ReliabilityRow> = groups
    .filter((row) => Number(row.whole) === 0 && row.agentId !== null)
    .map((row) => ({
      key: String(row.agentId),
      name: row.agentName ?? '',
      ...figuresOf(row),
    }))
    .sort((a, b) => b.runs - a.runs || a.name.localeCompare(b.name));
  const endedNow = ended(now);
  return {
    range: rangeOf(bounds),
    tiles: {
      ended: { value: endedNow, previous: then === null ? null : ended(then) },
      running: now.running,
      errorRate: { value: now.errorRate, previous: then?.errorRate ?? null },
      stopRate: { value: now.stopRate, previous: then?.stopRate ?? null },
      runSecsP95: { value: now.runSecs?.p95 ?? null, previous: then?.runSecs?.p95 ?? null },
    },
    rows,
    noAgent: figuresOf(groups.find((row) => Number(row.whole) === 0 && row.agentId === null)),
    errorKinds: kinds.map((row) => ({
      kind: row.kind,
      meaning: row.kind === null ? null : runErrorKindMeanings[row.kind],
      runs: count(row.runs),
      agents: (row.agents ?? []).toSorted((a, b) => a.localeCompare(b)),
      lastAt: row.lastAt.toISOString(),
    })),
    terminalReasons: terminals.map((row) => {
      const runs = count(row.runs);
      let meaning: string | null = null;
      if (!row.hasResult) meaning = NO_RESULT_MEANING;
      else if (row.reason !== null) meaning = terminalReasonMeanings[row.reason] ?? null;
      return {
        reason: row.reason,
        hasResult: row.hasResult,
        meaning,
        runs,
        share: runs / endedNow,
        agents: count(row.agents),
      };
    }),
    unfinished: unfinished.runs,
    moreUnfinished: unfinished.more,
  };
};
