import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Backfill for the observer cascade (server/modules/sessions/retireCascade.ts): retiring a chat now
 * retires the observer sessions watching it, but the observers of chats retired before it stayed
 * live, and each pulled its retired chat back into the owner's session list. This retires every
 * live observer session whose watched chat (observerSessions.rootSessionId) is retired. Only
 * `retired` is rewritten (declared in the step); updatedAt, the session's last activity, stays.
 *
 * The ids it retired are kept in retireBackfilledObservers, so the down restores exactly those rows
 * and no session the owner retired by hand. The record cascades away with a session or its user.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `CREATE TABLE "retireBackfilledObservers" (
       "sessionId" UUID PRIMARY KEY REFERENCES "sessions" ("id") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
    { transaction },
  );
  await sequelize.query(
    `INSERT INTO "retireBackfilledObservers" ("sessionId")
     SELECT DISTINCT "observer"."id" FROM "observerSessions" AS "link"
     JOIN "sessions" AS "chat" ON "chat"."id" = "link"."rootSessionId"
     JOIN "sessions" AS "observer" ON "observer"."id" = "link"."sessionId"
     WHERE "chat"."retired" AND NOT "observer"."retired"`,
    { transaction },
  );
  await sequelize.query(
    `UPDATE "sessions" SET "retired" = true
     WHERE "id" IN (SELECT "sessionId" FROM "retireBackfilledObservers")`,
    { transaction },
  );
};

// Restores exactly the sessions up retired, then drops the record.
export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `UPDATE "sessions" SET "retired" = false
     WHERE "id" IN (SELECT "sessionId" FROM "retireBackfilledObservers")`,
    { transaction },
  );
  await sequelize.query(`DROP TABLE "retireBackfilledObservers"`, { transaction });
};
