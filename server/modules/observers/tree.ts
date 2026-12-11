import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import type { SessionMode } from '../../../shared/validation/Session';

/*
 * A session tree: a root session and everything dispatched under it, following hand-offs. A session's
 * place up the tree is its dispatcher (parentSessionId); a hand-off successor has the old session's
 * parent, and the old session's children are moved to the successor (sessions/handOff.ts), so only a
 * root's successor has no parent, and is found through the old session's replacedBySessionId. A
 * replacement dispatch links up through replacesSessionId. The root is the session none of these
 * lead above, so it is the same session through every hand-off below it.
 *
 * Down the tree, a session's members are the sessions it dispatched, the ones it replaced and its
 * hand-off successor. Both walks use UNION, so a loop in the data ends them.
 */

const NEXT_UP = `COALESCE(
  "s"."parentSessionId",
  (SELECT "p"."id" FROM "sessions" AS "p" WHERE "p"."replacedBySessionId" = "s"."id" AND "p"."userId" = "s"."userId" LIMIT 1),
  "s"."replacesSessionId"
)`;

// The root of the session's tree: itself for a session nothing leads above; null when it is not the user's.
export const treeRootOf = async (userId: number, sessionId: string): Promise<string | null> => {
  const rows = await sequelize.query<{ id: string }>(
    `WITH RECURSIVE "up"("id", "next") AS (
       SELECT "s"."id", ${NEXT_UP} FROM "sessions" AS "s"
       WHERE "s"."id" = :sessionId AND "s"."userId" = :userId
       UNION
       SELECT "s"."id", ${NEXT_UP} FROM "sessions" AS "s"
       JOIN "up" ON "s"."id" = "up"."next"
       WHERE "s"."userId" = :userId
     )
     SELECT "id" FROM "up" WHERE "next" IS NULL`,
    { replacements: { userId, sessionId }, type: QueryTypes.SELECT },
  );
  return rows[0]?.id ?? null;
};

export interface TreeSession {
  id: string;
  agentId: number | null;
  mode: SessionMode;
}

// Every session of the tree under `rootId`, the root included.
export const treeSessionsOf = async (
  userId: number,
  rootId: string,
): Promise<Array<TreeSession>> =>
  sequelize.query<TreeSession>(
    `WITH RECURSIVE "down"("id") AS (
       SELECT "id" FROM "sessions" WHERE "id" = :rootId AND "userId" = :userId
       UNION
       SELECT "s"."id" FROM "down"
       JOIN "sessions" AS "above" ON "above"."id" = "down"."id"
       JOIN "sessions" AS "s" ON "s"."userId" = :userId
         AND ("s"."parentSessionId" = "above"."id"
           OR "s"."replacesSessionId" = "above"."id"
           OR "s"."id" = "above"."replacedBySessionId")
     )
     SELECT "s"."id", "s"."agentId", "s"."mode" FROM "down" JOIN "sessions" AS "s" ON "s"."id" = "down"."id"`,
    { replacements: { userId, rootId }, type: QueryTypes.SELECT },
  );
