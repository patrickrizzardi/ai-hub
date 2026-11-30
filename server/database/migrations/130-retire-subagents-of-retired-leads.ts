import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Backfill for the retire cascade (server/modules/sessions/retireCascade.ts): the owner's Retire now
 * retires every session below the one retired, but the sub-agents of leads retired before it were
 * never retired, because the owner never sees them. Each still holds its per-session scratch
 * databases. This retires every live sub-agent whose top lead is retired.
 *
 * A top lead is the session at the top of a parent chain: no parent, or one the owner handed over
 * (sessions.handedOver, the list's own definition of a top-level session). A handed-over session is
 * never a sub-agent here, and the walk does not climb through it, so what is below it follows it. A
 * session with a replacedBySessionId is already retired and its sub-agents moved to its successor,
 * which is the top lead they are judged by. A cycle someone wrote by hand is never reached from a
 * top lead and stays as it is. Only `retired` is rewritten (declared in the step); updatedAt, the
 * session's last activity, stays.
 *
 * The ids it retired are kept in retireBackfilledSessions, so the down restores exactly those rows
 * and no session the owner retired by hand, before or after. The record cascades away with a
 * session or its user. O(n) over sessions: one recursive walk down from the top leads.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `CREATE TABLE "retireBackfilledSessions" (
       "sessionId" UUID PRIMARY KEY REFERENCES "sessions" ("id") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
    { transaction },
  );
  await sequelize.query(
    `WITH RECURSIVE "tree" ("id", "topId") AS (
       SELECT "id", "id" FROM "sessions" WHERE "parentSessionId" IS NULL OR "handedOver"
       UNION
       SELECT "child"."id", "tree"."topId" FROM "sessions" AS "child"
       JOIN "tree" ON "child"."parentSessionId" = "tree"."id" AND NOT "child"."handedOver"
     )
     INSERT INTO "retireBackfilledSessions" ("sessionId")
     SELECT "tree"."id" FROM "tree"
     JOIN "sessions" AS "top" ON "top"."id" = "tree"."topId"
     JOIN "sessions" AS "below" ON "below"."id" = "tree"."id"
     WHERE "tree"."id" <> "tree"."topId" AND "top"."retired" AND NOT "below"."retired"`,
    { transaction },
  );
  await sequelize.query(
    `UPDATE "sessions" SET "retired" = true
     WHERE "id" IN (SELECT "sessionId" FROM "retireBackfilledSessions")`,
    { transaction },
  );
};

// Restores exactly the sessions up retired, then drops the record.
export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `UPDATE "sessions" SET "retired" = false
     WHERE "id" IN (SELECT "sessionId" FROM "retireBackfilledSessions")`,
    { transaction },
  );
  await sequelize.query(`DROP TABLE "retireBackfilledSessions"`, { transaction });
};
