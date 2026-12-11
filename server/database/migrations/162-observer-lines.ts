import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Observer lines (shared/validation/Org.ts, server/modules/observers/). The orgLines kind check
 * gains 'observe', the sessions mode check gains 'observe', and three tables hold the observers:
 * observerSessions (one row per observer agent and session tree, naming the tree's root session
 * and the observer's current session), observerCursors (per watched session, the last transcript
 * row the observer was shown) and observerSuggestions (what the observer sent, for the recap a
 * fresh observer session starts with).
 *
 * The down deletes every observe line and the three tables, and turns an observe session to
 * 'consult' (read-only, no hub tools) before narrowing the mode check, since a session left in
 * 'work' would run unrestricted.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "orgLines" DROP CONSTRAINT "orgLines_kind_check",
       ADD CONSTRAINT "orgLines_kind_check" CHECK ("kind" IN ('delegate', 'consult', 'observe'))`,
  );
  await run(
    transaction,
    `ALTER TABLE "sessions" DROP CONSTRAINT "sessions_mode_check",
       ADD CONSTRAINT "sessions_mode_check" CHECK ("mode" IN ('work', 'consult', 'brief', 'observe'))`,
  );
  await run(
    transaction,
    `CREATE TABLE "observerSessions" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "observerAgentId" BIGINT NOT NULL,
       "rootSessionId" UUID NOT NULL,
       "sessionId" UUID NOT NULL,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "observerSessions_tree_key" UNIQUE ("userId", "observerAgentId", "rootSessionId"),
       CONSTRAINT "observerSessions_agent_fkey" FOREIGN KEY ("observerAgentId", "userId")
         REFERENCES "agents" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "observerSessions_root_fkey" FOREIGN KEY ("rootSessionId", "userId")
         REFERENCES "sessions" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "observerSessions_session_fkey" FOREIGN KEY ("sessionId", "userId")
         REFERENCES "sessions" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
  await run(
    transaction,
    `CREATE INDEX "observerSessions_sessionId" ON "observerSessions" ("sessionId")`,
  );
  await run(
    transaction,
    `CREATE TABLE "observerCursors" (
       "observerId" BIGINT NOT NULL,
       "watchedSessionId" UUID NOT NULL,
       "lastMessageId" BIGINT NOT NULL,
       CONSTRAINT "observerCursors_pkey" PRIMARY KEY ("observerId", "watchedSessionId"),
       CONSTRAINT "observerCursors_observer_fkey" FOREIGN KEY ("observerId")
         REFERENCES "observerSessions" ("id") ON DELETE CASCADE,
       CONSTRAINT "observerCursors_watched_fkey" FOREIGN KEY ("watchedSessionId")
         REFERENCES "sessions" ("id") ON DELETE CASCADE
     )`,
  );
  await run(
    transaction,
    `CREATE TABLE "observerSuggestions" (
       "id" BIGSERIAL PRIMARY KEY,
       "observerId" BIGINT NOT NULL,
       "targetSessionId" UUID NOT NULL,
       "text" TEXT NOT NULL,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "observerSuggestions_observer_fkey" FOREIGN KEY ("observerId")
         REFERENCES "observerSessions" ("id") ON DELETE CASCADE,
       CONSTRAINT "observerSuggestions_target_fkey" FOREIGN KEY ("targetSessionId")
         REFERENCES "sessions" ("id") ON DELETE CASCADE
     )`,
  );
  await run(
    transaction,
    `CREATE INDEX "observerSuggestions_observerId" ON "observerSuggestions" ("observerId", "id")`,
  );
  await run(
    transaction,
    `CREATE INDEX "observerSuggestions_targetSessionId" ON "observerSuggestions" ("targetSessionId")`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `DROP TABLE "observerSuggestions"`);
  await run(transaction, `DROP TABLE "observerCursors"`);
  await run(transaction, `DROP TABLE "observerSessions"`);
  await run(transaction, `DELETE FROM "orgLines" WHERE "kind" = 'observe'`);
  await run(transaction, `UPDATE "sessions" SET "mode" = 'consult' WHERE "mode" = 'observe'`);
  await run(
    transaction,
    `ALTER TABLE "sessions" DROP CONSTRAINT "sessions_mode_check",
       ADD CONSTRAINT "sessions_mode_check" CHECK ("mode" IN ('work', 'consult', 'brief'))`,
  );
  await run(
    transaction,
    `ALTER TABLE "orgLines" DROP CONSTRAINT "orgLines_kind_check",
       ADD CONSTRAINT "orgLines_kind_check" CHECK ("kind" IN ('delegate', 'consult'))`,
  );
};
