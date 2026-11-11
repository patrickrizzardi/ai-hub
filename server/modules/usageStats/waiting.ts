import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { APPROVED_NOTE, REJECTED_PREFIX } from '../board/moves';
import type { ActorKind, TaskStatus } from '../../../shared/validation/Board';
import { waitStatuses } from '../../../shared/validation/UsageCards';
import type {
  UsageWaiting,
  WaitStatus,
  WaitingFigures,
  WaitingRow,
} from '../../../shared/validation/UsageCards';
import {
  LIST_CAP,
  accountCards,
  cardWork,
  cardWorkers,
  fourWeeks,
  inBefore,
  inRange,
  iso,
} from './cards';
import type { Bounds } from './range';
import { rangeOf } from './range';
import { spanBinds, spreadColumns, spreadOf } from './sql';
import type { SpreadColumns } from './sql';

/*
 * The Usage page's Waiting tab (shared/validation/UsageCards.ts UsageWaiting): where the account's
 * cards spent their time, from their history (taskEvents). Each event starts an interval that runs
 * to the card's next event (a window over the card's events) or to now. Two statements: CANDIDATES
 * finds the account's cards (cards.ts cardWork and accountCards), and WAITING reads them, each part
 * a GROUP BY over their intervals, returned as JSON.
 *
 * CANDIDATES binds $1 the user, $2 the account and $3 the earliest time any part reads (null for
 * `all`): a card whose last move came before it, and that is done or cancelled, has nothing in any
 * part and is not read. WAITING binds $1 the user, $2 and $3 the range, $4 the cards CANDIDATES
 * found, $5 and $6 the range before (null for `all`), $7 now, $8 to $12 the edges of the last four
 * weeks (cards.ts fourWeeks), and $13 and $14 the history notes of the owner's decision
 * (board/moves.ts).
 */

const inPrevious = (expr: string): string => inBefore(expr, '$5', '$6');

// The seconds of interval `i` within [from, to); `from` null for no start.
const clipped = (from: string, to: string): string =>
  `greatest(0, extract(epoch FROM least(i."end", ${to}::timestamptz)
                                  - greatest(i."at", coalesce(${from}::timestamptz, i."at"))))`;

const STATUS_COLUMNS = waitStatuses
  .map((status) => `coalesce(sum(s."now") FILTER (WHERE s."kind" = '${status}'), 0) AS "${status}"`)
  .join(',\n           ');

const STATUS_SPREADS = waitStatuses
  .map(
    (status) => `sum(g."${status}") AS "${status}Total", ${spreadColumns(`g."${status}"`, status)}`,
  )
  .join(',\n           ');

const WEEKS = [0, 1, 2, 3]
  .map(
    (week) =>
      `count(DISTINCT i."taskId") FILTER (WHERE i."at" >= $${8 + week}::timestamptz
                                            AND i."at" < $${9 + week}::timestamptz)`,
  )
  .join(', ');

const CANDIDATES = `WITH
  "candidates" AS (
    SELECT t."id" AS "taskId" FROM "tasks" t
     WHERE t."userId" = $1
       AND ($3::timestamptz IS NULL OR t."status" NOT IN ('done', 'cancelled')
            OR t."statusChangedAt" >= $3::timestamptz)),
  ${cardWork('"candidates"')}
${accountCards('"candidates"', '$2')}`;

const WAITING = `WITH
  "workers" AS (${cardWorkers('$4::bigint[]')}),
  "iv" AS (
    SELECT e."id", e."taskId", e."toStatus" AS "status", e."note", e."at",
           coalesce(e."until", $7::timestamptz) AS "end", e."until" IS NULL AS "open",
           CASE WHEN e."toStatus" <> 'blocked' THEN e."toStatus"
                WHEN coalesce(CASE WHEN e."until" IS NULL
                                   THEN t."status" = 'blocked' AND t."blockedBy" = 'patrick'
                                   ELSE e."nextActor" = 'owner' AND e."nextFrom" = 'blocked'
                                    AND e."nextTo" = 'inProgress'
                                    AND (e."nextNote" = $13::text
                                         OR starts_with(e."nextNote", $14::text)) END, false)
                  THEN 'blockedOwner'
                ELSE 'blockedLead' END AS "kind"
      FROM (SELECT x."id", x."taskId", x."toStatus", x."note", x."at",
                   lead(x."at") OVER w AS "until", lead(x."actorKind") OVER w AS "nextActor",
                   lead(x."fromStatus") OVER w AS "nextFrom", lead(x."toStatus") OVER w AS "nextTo",
                   lead(x."note") OVER w AS "nextNote"
              FROM "taskEvents" x
             WHERE x."userId" = $1 AND x."taskId" = ANY ($4::bigint[])
            WINDOW w AS (PARTITION BY x."taskId" ORDER BY x."at", x."id")) e
      JOIN "tasks" t ON t."id" = e."taskId"),
  "spent" AS (
    SELECT i."taskId", i."kind", sum(${clipped('$2', '$3')})::float8 AS "now",
           sum(CASE WHEN $5::timestamptz IS NULL THEN 0 ELSE ${clipped('$5', '$6')} END)::float8
             AS "before"
      FROM "iv" i WHERE i."kind" NOT IN ('done', 'cancelled')
     GROUP BY 1, 2),
  "finish" AS (
    SELECT "taskId", max("at") FILTER (WHERE ${inRange('"at"')}) AS "doneAt",
           max("at") FILTER (WHERE ${inPrevious('"at"')}) AS "doneBefore"
      FROM "iv" WHERE "status" = 'done' GROUP BY 1),
  "card" AS (
    SELECT t."id" AS "taskId", t."title", t."status", t."planId",
           (t."status" = 'blocked' AND t."blockedBy" = 'patrick') AS "waitsOnOwner",
           ${STATUS_COLUMNS},
           coalesce(sum(s."now"), 0) AS "life",
           coalesce(sum(s."before") FILTER (WHERE s."kind" = 'blockedOwner'), 0) AS "ownerBefore",
           d."doneAt", d."doneBefore",
           extract(epoch FROM d."doneAt" - t."createdAt")::float8 AS "cycle",
           extract(epoch FROM d."doneBefore" - t."createdAt")::float8 AS "cycleBefore"
      FROM "tasks" t
      LEFT JOIN "spent" s ON s."taskId" = t."id"
      LEFT JOIN "finish" d ON d."taskId" = t."id"
     WHERE t."userId" = $1 AND t."id" = ANY ($4::bigint[])
     GROUP BY t."id", d."doneAt", d."doneBefore"),
  "live" AS (SELECT * FROM "card" WHERE "life" > 0 OR "doneAt" IS NOT NULL),
  "grouped" AS (
    SELECT 'worker' AS "by", k."agentId" AS "key", k."name", NULL::text AS "planStatus", c.*
      FROM "live" c LEFT JOIN "workers" k ON k."taskId" = c."taskId"
    UNION ALL
    SELECT 'plan', c."planId", bp."title", bp."status", c.*
      FROM "live" c LEFT JOIN "boardPlans" bp ON bp."id" = c."planId" AND bp."userId" = $1),
  "groups" AS (
    SELECT g."by", g."key", max(g."name") AS "name", max(g."planStatus") AS "planStatus",
           count(*) AS "cards", count(g."doneAt") AS "done",
           ${spreadColumns('g."cycle"', 'cycle', 'g."cycle" IS NOT NULL')},
           ${STATUS_SPREADS},
           coalesce(json_agg(json_build_object(
             'id', g."taskId", 'title', g."title", 'status', g."status", 'cycleSecs', g."cycle",
             'waitsOnOwner', g."waitsOnOwner") ORDER BY g."rank")
             FILTER (WHERE g."rank" <= ${LIST_CAP}), '[]') AS "list"
      FROM (SELECT x.*, row_number() OVER (PARTITION BY x."by", x."key"
                                           ORDER BY x."life" DESC, x."taskId" DESC) AS "rank"
              FROM "grouped" x) g
     GROUP BY 1, 2),
  "tiles" AS (
    SELECT coalesce(sum("blockedOwner"), 0) AS "ownerSecs",
           coalesce(sum("ownerBefore"), 0) AS "ownerBefore",
           count("doneAt") AS "finished", count("doneBefore") AS "finishedBefore",
           percentile_disc(0.5) WITHIN GROUP (ORDER BY "cycle") AS "cycle",
           percentile_disc(0.5) WITHIN GROUP (ORDER BY "cycleBefore") AS "cycleBefore"
      FROM "card"),
  "waits" AS (
    SELECT i."taskId", t."title", bp."title" AS "plan", i."at" AS "since",
           extract(epoch FROM $7::timestamptz - i."at")::float8 AS "secs", i."note" AS "reason",
           row_number() OVER (ORDER BY i."at", i."taskId") AS "rank"
      FROM "iv" i
      JOIN "tasks" t ON t."id" = i."taskId"
      LEFT JOIN "boardPlans" bp ON bp."id" = t."planId" AND bp."userId" = $1
     WHERE i."open" AND i."kind" = 'blockedOwner'),
  "blocks" AS (
    SELECT i."taskId", t."title", bp."title" AS "plan", i."kind", i."note", i."at", i."open",
           extract(epoch FROM i."end" - i."at")::float8 AS "secs",
           row_number() OVER (ORDER BY i."end" - i."at" DESC, i."at" DESC, i."id" DESC) AS "rank"
      FROM "iv" i
      JOIN "tasks" t ON t."id" = i."taskId"
      LEFT JOIN "boardPlans" bp ON bp."id" = t."planId" AND bp."userId" = $1
     WHERE i."status" = 'blocked' AND i."at" < $3::timestamptz
       AND ($2::timestamptz IS NULL OR i."end" > $2::timestamptz)),
  "histories" AS (
    SELECT e."taskId", json_agg(json_build_object(
             'fromStatus', e."fromStatus", 'toStatus', e."toStatus", 'actorKind', e."actorKind",
             'actorName', CASE e."actorKind" WHEN 'agent' THEN a."name"
                                             WHEN 'owner' THEN u."name" ELSE 'Hub' END,
             'note', e."note", 'at', e."at") ORDER BY e."at", e."id") AS "events"
      FROM "taskEvents" e
      LEFT JOIN "agents" a ON a."id" = e."actorAgentId" AND a."userId" = $1
      LEFT JOIN "users" u ON u."id" = e."userId"
     WHERE e."userId" = $1
       AND e."taskId" IN (SELECT "taskId" FROM "blocks" WHERE "rank" <= ${LIST_CAP})
     GROUP BY 1)
SELECT
  (SELECT row_to_json(t) FROM "tiles" t) AS "tiles",
  (SELECT coalesce(json_agg(g), '[]') FROM "groups" g) AS "groups",
  (SELECT count(*) FROM "waits") AS "waiting",
  (SELECT coalesce(json_agg(w ORDER BY w."rank"), '[]') FROM "waits" w
    WHERE w."rank" <= ${LIST_CAP}) AS "waits",
  (SELECT count(*) FROM "blocks") AS "blockCount",
  (SELECT coalesce(json_agg(b ORDER BY b."rank"), '[]') FROM "blocks" b
    WHERE b."rank" <= ${LIST_CAP}) AS "blocks",
  (SELECT coalesce(json_object_agg(h."taskId", h."events"), '{}') FROM "histories" h)
    AS "histories",
  (SELECT json_build_array(${WEEKS}) FROM "iv" i WHERE i."status" = 'done') AS "perWeek"`;

type Num = number | null;

interface TilesJson {
  ownerSecs: number;
  ownerBefore: number;
  finished: number;
  finishedBefore: number;
  cycle: Num;
  cycleBefore: Num;
}

type GroupJson = SpreadColumns<'cycle'> &
  SpreadColumns<WaitStatus> &
  Record<`${WaitStatus}Total`, number> & {
    by: 'worker' | 'plan';
    key: number | null;
    name: string | null;
    planStatus: TaskStatus | null;
    cards: number;
    done: number;
    list: WaitingRow['list'];
  };

interface WaitJson {
  taskId: number;
  title: string;
  plan: string | null;
  since: string;
  secs: number;
  reason: string | null;
}

interface BlockJson {
  taskId: number;
  title: string;
  plan: string | null;
  kind: 'blockedOwner' | 'blockedLead';
  note: string | null;
  at: string;
  open: boolean;
  secs: number;
}

interface EventJson {
  fromStatus: TaskStatus | null;
  toStatus: TaskStatus;
  actorKind: ActorKind;
  actorName: string | null;
  note: string | null;
  at: string;
}

interface WaitingSql {
  tiles: TilesJson;
  groups: Array<GroupJson>;
  waiting: string;
  waits: Array<WaitJson>;
  blockCount: string;
  blocks: Array<BlockJson>;
  histories: Record<string, Array<EventJson>>;
  perWeek: Array<number>;
}

const figuresOf = (group: GroupJson): WaitingFigures => ({
  cards: group.cards,
  done: group.done,
  cycleSecs: spreadOf(group, 'cycle'),
  statuses: Object.fromEntries(
    waitStatuses.map((status) => [
      status,
      { total: group[`${status}Total`], perCard: spreadOf(group, status) },
    ]),
  ) as WaitingFigures['statuses'],
});

// The keyed rows of one grouping, most cards first, and the figures of its null key (or null).
const rowsOf = (
  groups: Array<GroupJson>,
  by: GroupJson['by'],
): { rows: Array<WaitingRow>; none: WaitingFigures | null } => {
  const mine = groups.filter((group) => group.by === by);
  const none = mine.find((group) => group.key === null);
  return {
    none: none === undefined ? null : figuresOf(none),
    rows: mine
      .filter((group) => group.key !== null)
      .map((group) => ({
        key: String(group.key),
        name: group.name ?? '',
        status: group.planStatus,
        ...figuresOf(group),
        list: group.list,
        moreCards: group.cards - group.list.length,
      }))
      .sort((a, b) => b.cards - a.cards || a.name.localeCompare(b.name)),
  };
};

/** The Waiting tab over the range, at `now` (open intervals run to it). */
export const usageWaiting = async (
  userId: number,
  bounds: Bounds,
  now: Date,
): Promise<UsageWaiting> => {
  const weeks = fourWeeks(bounds.weekStart, now);
  const starts = [bounds.from, bounds.previous?.from ?? null, weeks[0] ?? null];
  const earliest = starts.includes(null)
    ? null
    : new Date(Math.min(...starts.map((start) => start?.getTime() ?? 0)));
  const [user, from, to, account] = spanBinds(userId, bounds);
  const [found] = await sequelize.query<{ ids: Array<string> }>(CANDIDATES, {
    bind: [user, account, earliest?.toISOString() ?? null],
    type: QueryTypes.SELECT,
  });
  const [answer] = await sequelize.query<WaitingSql>(WAITING, {
    bind: [
      user,
      from,
      to,
      found?.ids ?? [],
      bounds.previous?.from.toISOString() ?? null,
      bounds.previous?.to.toISOString() ?? null,
      now.toISOString(),
      ...weeks.map((edge) => edge.toISOString()),
      APPROVED_NOTE,
      REJECTED_PREFIX,
    ],
    type: QueryTypes.SELECT,
  });
  if (answer === undefined) throw new Error('The Waiting query returned no row');
  const { tiles } = answer;
  const before = bounds.previous !== null;
  const workers = rowsOf(answer.groups, 'worker');
  const plans = rowsOf(answer.groups, 'plan');
  const [longest] = answer.waits;
  const histories = Object.fromEntries(
    Object.entries(answer.histories).map(([taskId, events]) => [
      taskId,
      events.map((event) => ({ ...event, at: iso(event.at) })),
    ]),
  );
  return {
    range: rangeOf(bounds),
    tiles: {
      waitingNow: {
        cards: Number(answer.waiting),
        longest:
          longest === undefined
            ? null
            : {
                task: { id: longest.taskId, title: longest.title },
                since: iso(longest.since),
                secs: longest.secs,
              },
      },
      blockedOnOwnerSecs: { value: tiles.ownerSecs, previous: before ? tiles.ownerBefore : null },
      cycleSecs: { value: tiles.cycle, previous: before ? tiles.cycleBefore : null },
      finished: { value: tiles.finished, previous: before ? tiles.finishedBefore : null },
    },
    workers: workers.rows,
    noWorker: workers.none,
    plans: plans.rows,
    noPlan: plans.none,
    blocks: answer.blocks.map((block) => ({
      task: { id: block.taskId, title: block.title },
      plan: block.plan,
      on: block.kind === 'blockedOwner' ? 'owner' : 'lead',
      reason: block.note,
      at: iso(block.at),
      secs: block.secs,
      open: block.open,
    })),
    moreBlocks: Number(answer.blockCount) - answer.blocks.length,
    histories,
    waitingOnOwner: answer.waits.map((wait) => ({
      task: { id: wait.taskId, title: wait.title },
      plan: wait.plan,
      since: iso(wait.since),
      secs: wait.secs,
      reason: wait.reason,
    })),
    finishedPerWeek: answer.perWeek.map((cards, index) => ({
      from: (weeks[index] ?? now).toISOString(),
      to: (weeks[index + 1] ?? now).toISOString(),
      cards,
    })),
  };
};
