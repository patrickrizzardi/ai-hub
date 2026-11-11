import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Task from '../../database/models/Task';
import { LibraryError } from '../library/errors';
import type {
  TaskUsageDetail,
  TaskUsageRow,
  TaskUsageRows,
} from '../../../shared/validation/UsageStats';
import { ATTRIBUTED, FIGURES, NONE, liveOf, rowSpread, runSpread, totalsOf } from './attribution';
import type { FigureColumns, RunSpreadColumns } from './attribution';
import type { Bounds } from './range';
import { rangeOf } from './range';
import { count, spanBinds } from './sql';

/*
 * The Tasks lens of the Usage page and one card's worker and rounds
 * (shared/validation/UsageStats.ts). A card's figures are its verifier sessions' whole usage and its
 * workers' usage inside the intervals the card was in progress (attribution.ts); every other usage
 * row makes the lens's outside figures.
 */

interface TaskRowSql extends FigureColumns, RunSpreadColumns {
  taskId: string | null;
  grouped: number;
  title: string | null;
  plan: string | null;
  rounds: string | null;
  findings: string | null;
  worker: string | null;
  status: TaskUsageRow['status'] | null;
  blockedBy: TaskUsageRow['blockedBy'];
}

/** The Tasks lens over the range: every card with usage in the range, most tokens first. */
export const taskUsageRows = async (userId: number, bounds: Bounds): Promise<TaskUsageRows> => {
  const groups = await sequelize.query<TaskRowSql>(
    `WITH ${ATTRIBUTED},
       "g" AS (
         SELECT a."taskId", GROUPING(a."taskId") AS "grouped", ${FIGURES}
           FROM "a" GROUP BY GROUPING SETS ((a."taskId"), ())),
       "d" AS (${runSpread('a."taskId"')})
     SELECT g.*, d.*, t."title", t."status", t."blockedBy", bp."title" AS "plan",
            (SELECT count(DISTINCT v."round") FROM "taskVerifications" v
              WHERE v."taskId" = t."id" AND v."userId" = $1) AS "rounds",
            (SELECT coalesce(sum(cardinality(v."findings")), 0) FROM "taskVerifications" v
              WHERE v."taskId" = t."id" AND v."userId" = $1 AND v."verdict" IS NOT NULL)
              AS "findings",
            (SELECT ag."name" FROM "taskEvents" e
               JOIN "sessions" s ON s."id" = e."actorSessionId"
               LEFT JOIN "agents" ag ON ag."id" = s."agentId" AND ag."userId" = $1
              WHERE e."taskId" = t."id" AND e."userId" = $1 AND e."toStatus" = 'inProgress'
              ORDER BY e."at" DESC, e."id" DESC LIMIT 1) AS "worker"
       FROM "g"
       LEFT JOIN "d" ON d."key" = g."taskId" AND g."grouped" = 0
       LEFT JOIN "tasks" t ON t."id" = g."taskId" AND t."userId" = $1
       LEFT JOIN "boardPlans" bp ON bp."id" = t."planId" AND bp."userId" = $1`,
    { bind: spanBinds(userId, bounds), type: QueryTypes.SELECT },
  );
  let total = NONE;
  let outside = NONE;
  const rows: Array<TaskUsageRow> = [];
  for (const group of groups) {
    if (Number(group.grouped) === 1) total = totalsOf(group);
    else if (group.taskId === null || group.title === null || group.status === null) {
      outside = totalsOf(group);
    } else {
      rows.push({
        key: String(group.taskId),
        name: group.title,
        ...totalsOf(group),
        spread: rowSpread(group),
        plan: group.plan,
        rounds: count(group.rounds),
        findings: count(group.findings),
        worker: group.worker,
        status: group.status,
        blockedBy: group.blockedBy,
      });
    }
  }
  rows.sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name));
  return { lens: 'tasks', range: rangeOf(bounds), total, outside, rows };
};

type Verdict = TaskUsageDetail['rounds'][number]['runs'][number]['verdict'];

interface RunSql {
  kind: 'worker' | 'verifier';
  sessionId: string;
  round: number | null;
  verdict: Verdict;
  findings: Array<string> | null;
  agentName: string | null;
  model: TaskUsageDetail['workers'][number]['model'];
  effort: TaskUsageDetail['workers'][number]['effort'];
  tokens: string;
  ms: string;
  live: boolean;
}

/**
 * One card's runs over the range: its workers in the order they first moved it into inProgress,
 * then its verifier sessions by round. Each carries its figures for this card in the range (0 when
 * it spent nothing on it there). Another user's card, or none, is a 404.
 */
export const taskUsageDetail = async (
  userId: number,
  taskId: number,
  bounds: Bounds,
): Promise<TaskUsageDetail> => {
  const task = await Task.findOne({ where: { id: taskId, userId }, attributes: ['id'] });
  if (task === null) throw new LibraryError('No such task', 'notFound');
  const found = await sequelize.query<RunSql>(
    `WITH ${ATTRIBUTED},
       "f" AS (
         SELECT a."sessionId", sum(a."tokens") AS "tokens", sum(a."ms") AS "ms"
           FROM "a" WHERE a."taskId" = $5 GROUP BY a."sessionId"),
       "lines" AS (
         SELECT 'worker' AS "kind", e."actorSessionId" AS "sessionId", NULL::int AS "round",
                NULL::text AS "verdict", NULL::text[] AS "findings", s."agentId",
                min(e."at") AS "at", 0::bigint AS "id"
           FROM "taskEvents" e JOIN "sessions" s ON s."id" = e."actorSessionId"
          WHERE e."taskId" = $5 AND e."userId" = $1 AND e."toStatus" = 'inProgress'
          GROUP BY e."actorSessionId", s."agentId"
         UNION ALL
         SELECT 'verifier', v."sessionId", v."round", v."verdict", v."findings", v."agentId",
                v."createdAt", v."id"
           FROM "taskVerifications" v WHERE v."taskId" = $5 AND v."userId" = $1)
     SELECT r."kind", r."sessionId", r."round", r."verdict", r."findings",
            ag."name" AS "agentName", ag."defaultModel" AS "model", ag."defaultEffort" AS "effort",
            coalesce(f."tokens", 0) AS "tokens", coalesce(f."ms", 0) AS "ms",
            ${liveOf('r."sessionId"')} AS "live"
       FROM "lines" r
       LEFT JOIN "f" ON f."sessionId" = r."sessionId"
       LEFT JOIN "agents" ag ON ag."id" = r."agentId" AND ag."userId" = $1
      ORDER BY r."kind" DESC, r."round", r."at", r."id"`,
    { bind: [...spanBinds(userId, bounds), taskId], type: QueryTypes.SELECT },
  );
  const line = (run: RunSql): TaskUsageDetail['workers'][number] => ({
    sessionId: run.sessionId,
    agentName: run.agentName,
    model: run.model,
    effort: run.effort,
    tokens: count(run.tokens),
    secs: count(run.ms) / 1000,
    live: run.live,
  });
  const rounds: TaskUsageDetail['rounds'] = [];
  for (const run of found) {
    if (run.kind !== 'verifier' || run.round === null) continue;
    const last = rounds.at(-1);
    const entry = { ...line(run), verdict: run.verdict, findings: run.findings ?? [] };
    if (last?.round === run.round) last.runs.push(entry);
    else rounds.push({ round: run.round, runs: [entry] });
  }
  return {
    key: String(taskId),
    workers: found.filter((run) => run.kind === 'worker').map(line),
    rounds,
  };
};
