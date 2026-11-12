import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import BoardPlan from '../../database/models/BoardPlan';
import { LibraryError } from '../library/errors';
import type {
  PlanUsageDetail,
  PlanUsageRow,
  PlanUsageRows,
} from '../../../shared/validation/UsageStats';
import { ATTRIBUTED, FIGURES, NONE, chatName, rowSpread, runSpread, totalsOf } from './attribution';
import type { FigureColumns, RunSpreadColumns } from './attribution';
import type { Bounds } from './range';
import { rangeOf } from './range';
import { count, spanBinds } from './sql';

/*
 * The Plans lens of the Usage page and one plan's chats and tasks (shared/validation/UsageStats.ts).
 * A plan's figures are its cards' (as the Tasks lens counts them) and its planning sessions' trees
 * (planSessions), each usage row in at most one plan (attribution.ts); every other row makes the
 * lens's outside figures.
 */

interface PlanRowSql extends FigureColumns, RunSpreadColumns {
  planId: string | null;
  grouped: number;
  tasks: string;
  title: string | null;
  status: PlanUsageRow['status'] | null;
  byAgent: PlanUsageRow['byAgent'] | null;
}

/** The Plans lens over the range: every plan with usage in the range, most tokens first. */
export const planUsageRows = async (userId: number, bounds: Bounds): Promise<PlanUsageRows> => {
  const groups = await sequelize.query<PlanRowSql>(
    `WITH ${ATTRIBUTED},
       "g" AS (
         SELECT a."planId", GROUPING(a."planId") AS "grouped", ${FIGURES},
                count(DISTINCT a."planTaskId") AS "tasks"
           FROM "a" GROUP BY GROUPING SETS ((a."planId"), ())),
       "b" AS (
         SELECT x."planId",
                json_agg(json_build_object('name', ag."name", 'tokens', x."tokens")
                         ORDER BY x."tokens" DESC, ag."name") AS "byAgent"
           FROM (SELECT a."planId", a."agentId", sum(a."tokens") AS "tokens"
                   FROM "a" WHERE a."planId" IS NOT NULL
                  GROUP BY a."planId", a."agentId") x
           LEFT JOIN "agents" ag ON ag."id" = x."agentId" AND ag."userId" = $1
          GROUP BY x."planId"),
       "d" AS (${runSpread('a."planId"')})
     SELECT g.*, d.*, bp."title", bp."status", b."byAgent"
       FROM "g"
       LEFT JOIN "d" ON d."key" = g."planId" AND g."grouped" = 0
       LEFT JOIN "boardPlans" bp ON bp."id" = g."planId" AND bp."userId" = $1
       LEFT JOIN "b" ON b."planId" = g."planId" AND g."grouped" = 0`,
    { bind: spanBinds(userId, bounds), type: QueryTypes.SELECT },
  );
  let total = NONE;
  let outside = NONE;
  const rows: Array<PlanUsageRow> = [];
  for (const group of groups) {
    if (Number(group.grouped) === 1) total = totalsOf(group);
    else if (group.planId === null || group.title === null || group.status === null) {
      outside = totalsOf(group);
    } else {
      rows.push({
        key: String(group.planId),
        name: group.title,
        ...totalsOf(group),
        spread: rowSpread(group),
        tasks: count(group.tasks),
        byAgent: (group.byAgent ?? []).map(({ name, tokens }) => ({
          name,
          tokens: Number(tokens),
        })),
        status: group.status,
      });
    }
  }
  rows.sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name));
  return { lens: 'plans', range: rangeOf(bounds), total, outside, rows };
};

interface ChatSql {
  sessionId: string;
  name: string;
  sequence: PlanUsageDetail['chats'][number]['sequence'];
  tokens: string;
  ms: string;
}

interface TaskSql {
  id: string;
  title: string;
  rounds: string;
  tokens: string;
  ms: string;
  status: PlanUsageDetail['tasks'][number]['status'];
  blockedBy: PlanUsageDetail['tasks'][number]['blockedBy'];
}

/**
 * One plan's figures over the range: its planning chats (every one, oldest first, with what its tree
 * spent on the plan in the range) and its cards with usage in the range, most tokens first. Another
 * user's plan, or none, is a 404.
 */
export const planUsageDetail = async (
  userId: number,
  planId: number,
  bounds: Bounds,
): Promise<PlanUsageDetail> => {
  const plan = await BoardPlan.findOne({ where: { id: planId, userId }, attributes: ['id'] });
  if (plan === null) throw new LibraryError('No such plan', 'notFound');
  const binds = [...spanBinds(userId, bounds), planId];
  const [chats, tasks] = await Promise.all([
    sequelize.query<ChatSql>(
      `WITH ${ATTRIBUTED},
         "f" AS (
           SELECT a."planningId", sum(a."tokens") AS "tokens", sum(a."ms") AS "ms"
             FROM "a" WHERE a."planId" = $5 AND a."planningId" IS NOT NULL
            GROUP BY a."planningId"),
         "ps" AS (
           SELECT DISTINCT ON (ps."sessionId") ps."sessionId", ps."sequence"
             FROM "planSessions" ps
            WHERE ps."planId" = $5 AND ps."userId" = $1 AND ps."sessionId" IS NOT NULL
            ORDER BY ps."sessionId", ps."id" DESC)
       SELECT ps."sessionId", ps."sequence", ${chatName('$6')} AS "name",
              coalesce(f."tokens", 0) AS "tokens", coalesce(f."ms", 0) AS "ms"
         FROM "ps"
         JOIN "sessions" s ON s."id" = ps."sessionId"
         LEFT JOIN "agents" ag ON ag."id" = s."agentId" AND ag."userId" = $1
         LEFT JOIN "f" ON f."planningId" = ps."sessionId"
        ORDER BY s."createdAt", s."id"`,
      { bind: [...binds, bounds.tz], type: QueryTypes.SELECT },
    ),
    sequelize.query<TaskSql>(
      `WITH ${ATTRIBUTED}
       SELECT t."id", t."title", t."status", t."blockedBy",
              sum(a."tokens") AS "tokens", sum(a."ms") AS "ms",
              (SELECT count(DISTINCT v."round") FROM "taskVerifications" v
                WHERE v."taskId" = t."id" AND v."userId" = $1) AS "rounds"
         FROM "a" JOIN "tasks" t ON t."id" = a."planTaskId" AND t."userId" = $1
        WHERE a."planId" = $5
        GROUP BY t."id"
        ORDER BY sum(a."tokens") DESC, t."title"`,
      { bind: binds, type: QueryTypes.SELECT },
    ),
  ]);
  return {
    key: String(planId),
    chats: chats.map((chat) => ({
      sessionId: chat.sessionId,
      name: chat.name,
      sequence: chat.sequence,
      tokens: count(chat.tokens),
      secs: count(chat.ms) / 1000,
    })),
    tasks: tasks.map((task) => ({
      id: Number(task.id),
      title: task.title,
      rounds: count(task.rounds),
      tokens: count(task.tokens),
      secs: count(task.ms) / 1000,
      status: task.status,
      blockedBy: task.blockedBy,
    })),
  };
};
