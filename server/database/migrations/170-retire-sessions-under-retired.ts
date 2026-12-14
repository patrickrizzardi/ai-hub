import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `CREATE TABLE "retireBackfilledUnderRetired" (
       "sessionId" UUID PRIMARY KEY REFERENCES "sessions" ("id") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
    { transaction },
  );
  await sequelize.query(
    `WITH RECURSIVE "links" ("a", "b") AS (
       SELECT "id", "replacedBySessionId" FROM "sessions" WHERE "replacedBySessionId" IS NOT NULL
       UNION
       SELECT "id", "replacesSessionId" FROM "sessions" WHERE "replacesSessionId" IS NOT NULL
     ), "heldByLive" ("id") AS (
       SELECT "id" FROM "sessions"
       WHERE NOT "retired" AND "id" IN (SELECT "a" FROM "links" UNION SELECT "b" FROM "links")
       UNION
       SELECT CASE WHEN "links"."a" = "heldByLive"."id" THEN "links"."b" ELSE "links"."a" END
       FROM "links" JOIN "heldByLive" ON "links"."a" = "heldByLive"."id" OR "links"."b" = "heldByLive"."id"
     ), "below" ("id") AS (
       SELECT "child"."id" FROM "sessions" AS "top"
       JOIN "sessions" AS "child" ON "child"."parentSessionId" = "top"."id" AND NOT "child"."handedOver"
       WHERE "top"."retired" AND "top"."id" NOT IN (SELECT "id" FROM "heldByLive")
       UNION
       SELECT "child"."id" FROM "sessions" AS "child"
       JOIN "below" ON "child"."parentSessionId" = "below"."id" AND NOT "child"."handedOver"
     )
     INSERT INTO "retireBackfilledUnderRetired" ("sessionId")
     SELECT "session"."id" FROM "sessions" AS "session"
     WHERE NOT "session"."retired"
       AND (
         "session"."id" IN (SELECT "id" FROM "below")
         OR "session"."id" IN (
           SELECT "link"."sessionId" FROM "observerSessions" AS "link"
           JOIN "sessions" AS "chat" ON "chat"."id" = "link"."rootSessionId"
           WHERE "chat"."retired" AND "chat"."id" NOT IN (SELECT "id" FROM "heldByLive")
         )
         OR ("session"."mode" = 'observe'
             AND "session"."id" NOT IN (SELECT "sessionId" FROM "observerSessions"))
       )`,
    { transaction },
  );
  await sequelize.query(
    `UPDATE "sessions" SET "retired" = true
     WHERE "id" IN (SELECT "sessionId" FROM "retireBackfilledUnderRetired")`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `UPDATE "sessions" SET "retired" = false
     WHERE "id" IN (SELECT "sessionId" FROM "retireBackfilledUnderRetired")`,
    { transaction },
  );
  await sequelize.query(`DROP TABLE "retireBackfilledUnderRetired"`, { transaction });
};
