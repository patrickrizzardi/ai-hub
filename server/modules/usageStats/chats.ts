import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import TaskVerification from '../../database/models/TaskVerification';
import { LibraryError } from '../library/errors';
import { ownedSession } from '../sessions/sessions';
import type {
  ChatUsageDetail,
  ChatUsageRow,
  ChatUsageRows,
} from '../../../shared/validation/UsageStats';
import {
  ATTRIBUTED,
  FIGURES,
  NONE,
  cardOf,
  chatName,
  liveOf,
  rowSpread,
  runSpread,
  totalsOf,
} from './attribution';
import type { FigureColumns, RunSpreadColumns } from './attribution';
import type { Bounds } from './range';
import { rangeOf } from './range';
import { count, spanBinds } from './sql';

/*
 * The Chats lens of the Usage page and one chat's dispatch tree (shared/validation/UsageStats.ts).
 * A chat is a session with no parent that the Sessions list shows, so never a verifier session;
 * its figures are every usage row of its tree (attribution.ts). The rows of a tree whose root is a
 * verifier make the lens's outside figures.
 */

interface ChatRowSql extends FigureColumns, RunSpreadColumns {
  chatId: string | null;
  grouped: number;
  name: string | null;
  subAgents: string;
  sequence: ChatUsageRow['sequence'];
  status: ChatUsageRow['status'];
}

/** The Chats lens over the range: every chat with usage in its tree, most tokens first. */
export const chatUsageRows = async (userId: number, bounds: Bounds): Promise<ChatUsageRows> => {
  const groups = await sequelize.query<ChatRowSql>(
    `WITH ${ATTRIBUTED},
       "g" AS (
         SELECT a."chatId", GROUPING(a."chatId") AS "grouped", ${FIGURES},
                count(DISTINCT a."sessionId") FILTER (WHERE a."sessionId" <> a."chatId")
                  AS "subAgents"
           FROM "a" GROUP BY GROUPING SETS ((a."chatId"), ())),
       "d" AS (${runSpread('a."chatId"')}),
       "open" AS (
         SELECT DISTINCT r."sessionId" AS "id" FROM "runs" r
          WHERE r."userId" = $1 AND r."endedAt" IS NULL),
       "openUp" AS (
         SELECT o."id" AS "start", s."id", s."parentSessionId", 0 AS "depth"
           FROM "open" o JOIN "sessions" s ON s."id" = o."id"
         UNION ALL
         SELECT "openUp"."start", s."id", s."parentSessionId", "openUp"."depth" + 1
           FROM "openUp" JOIN "sessions" s ON s."id" = "openUp"."parentSessionId"
          WHERE "openUp"."depth" < 64),
       "liveRoot" AS (
         SELECT DISTINCT ON ("start") "id" FROM "openUp" ORDER BY "start", "depth" DESC)
     SELECT g.*, d.*, ${chatName('$5')} AS "name",
            (SELECT ps."sequence" FROM "planSessions" ps
              WHERE ps."sessionId" = g."chatId" AND ps."userId" = $1
              ORDER BY ps."id" DESC LIMIT 1) AS "sequence",
            CASE
              WHEN EXISTS (SELECT 1 FROM "liveRoot" l WHERE l."id" = g."chatId") THEN 'running'
              WHEN (SELECT r."outcome" FROM "runs" r WHERE r."sessionId" = g."chatId"
                     ORDER BY r."id" DESC LIMIT 1) = 'stopped' THEN 'stopped'
              ELSE 'idle'
            END AS "status"
       FROM "g"
       LEFT JOIN "d" ON d."key" = g."chatId" AND g."grouped" = 0
       LEFT JOIN "sessions" s ON s."id" = g."chatId"
       LEFT JOIN "agents" ag ON ag."id" = s."agentId" AND ag."userId" = $1`,
    { bind: [...spanBinds(userId, bounds), bounds.tz], type: QueryTypes.SELECT },
  );
  let total = NONE;
  let outside = NONE;
  const rows: Array<ChatUsageRow> = [];
  for (const group of groups) {
    if (Number(group.grouped) === 1) total = totalsOf(group);
    else if (group.chatId === null) outside = totalsOf(group);
    else {
      rows.push({
        key: group.chatId,
        name: group.name ?? '',
        ...totalsOf(group),
        spread: rowSpread(group),
        subAgents: count(group.subAgents),
        sequence: group.sequence,
        status: group.status,
      });
    }
  }
  rows.sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name));
  return { lens: 'chats', range: rangeOf(bounds), total, outside, rows };
};

type Line = ChatUsageDetail['lines'][number];

interface LineSql {
  sessionId: string;
  parentSessionId: string | null;
  createdAt: Date;
  agentName: string | null;
  model: Line['model'];
  effort: Line['effort'];
  tokens: string;
  ms: string;
  live: boolean;
  round: number | null;
  verdict: 'pass' | 'fail' | 'none' | null;
  findings: number | null;
  taskId: string | null;
  taskTitle: string | null;
}

// The chat's sessions in tree order: the root at depth 0, then depth first, oldest first among
// siblings; a session whose parent did not run in the range hangs under the root at depth 1.
const treeOrder = (key: string, found: Array<LineSql>): Array<LineSql & { depth: number }> => {
  const ran = new Set(found.map((line) => line.sessionId));
  const children = new Map<string, Array<LineSql>>();
  for (const line of found) {
    if (line.sessionId === key) continue;
    const parent =
      line.parentSessionId !== null && ran.has(line.parentSessionId) ? line.parentSessionId : key;
    children.set(parent, [...(children.get(parent) ?? []), line]);
  }
  const out: Array<LineSql & { depth: number }> = [];
  const walk = (parent: string, depth: number): void => {
    const below = (children.get(parent) ?? []).toSorted(
      (a, b) =>
        a.createdAt.getTime() - b.createdAt.getTime() || a.sessionId.localeCompare(b.sessionId),
    );
    for (const line of below) {
      out.push({ ...line, depth });
      walk(line.sessionId, depth + 1);
    }
  };
  const root = found.find((line) => line.sessionId === key);
  if (root !== undefined) out.push({ ...root, depth: 0 });
  walk(key, 1);
  return out;
};

/**
 * One chat's tree over the range. Another user's session, no such session, or a session that is no
 * chat (one with a parent, or a verifier) is a 404.
 */
export const chatUsageDetail = async (
  userId: number,
  sessionId: string,
  bounds: Bounds,
): Promise<ChatUsageDetail> => {
  const session = await ownedSession(userId, sessionId);
  const verifier = await TaskVerification.count({ where: { sessionId: session.id, userId } });
  if (session.parentSessionId !== null || verifier > 0) {
    throw new LibraryError('No such chat', 'notFound');
  }
  const found = await sequelize.query<LineSql>(
    `WITH ${ATTRIBUTED}
     SELECT a."sessionId", s."parentSessionId", s."createdAt", ag."name" AS "agentName",
            ag."defaultModel" AS "model", ag."defaultEffort" AS "effort",
            sum(a."tokens") AS "tokens", sum(a."ms") AS "ms", ${liveOf('a."sessionId"')} AS "live",
            tv."round", tv."verdict", cardinality(tv."findings") AS "findings",
            t."id" AS "taskId", t."title" AS "taskTitle"
       FROM "a"
       JOIN "sessions" s ON s."id" = a."sessionId"
       LEFT JOIN "agents" ag ON ag."id" = s."agentId" AND ag."userId" = $1
       ${cardOf('a."sessionId"', 'worked_h')}
      WHERE a."chatId" = $5
      GROUP BY a."sessionId", s."id", ag."id", tv."id", t."id"`,
    { bind: [...spanBinds(userId, bounds), session.id], type: QueryTypes.SELECT },
  );
  return {
    key: session.id,
    lines: treeOrder(session.id, found).map((line) => ({
      sessionId: line.sessionId,
      agentName: line.agentName,
      model: line.model,
      effort: line.effort,
      tokens: count(line.tokens),
      secs: count(line.ms) / 1000,
      live: line.live,
      parentSessionId: line.parentSessionId,
      depth: line.depth,
      task:
        line.taskId === null || line.taskTitle === null
          ? null
          : { id: Number(line.taskId), title: line.taskTitle },
      verification:
        line.round === null
          ? null
          : { round: line.round, verdict: line.verdict, findings: line.findings ?? 0 },
    })),
  };
};
