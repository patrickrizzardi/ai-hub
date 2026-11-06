import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Verifiers (server/modules/board/verify.ts): agents that check a finished card's claims, the lists
 * that allow them, the lenses each card asks for, the verdicts, and a spike's time box deadline.
 *
 * agents.verifierLens: a short label ("security", "code") that makes the agent usable as a
 * verifier; null for every agent from before this migration, which is then no verifier.
 *
 * orgSettings: one row per user, created on first write. verifierAgentIds are the verifier agents
 * the user's org allows; no row reads as an empty list, which means no verifiers.
 *
 * boardPlans.verifierAgentIds: a plan's own allowed list, replacing the org's for its cards; null
 * (every plan from before this migration) means the org's list applies.
 *
 * tasks.verifyLenses: the lenses planning picked for the card (O12); empty for every card from
 * before this migration, which is verified by its leader as before.
 * tasks.failedVerifications: how many verification rounds of the card failed; 0 for every card.
 * tasks.timeBoxAt: when an accepted spike's time box runs out; the hub wakes the accepting session
 * then (board/triggers.ts). Null for every card from before this migration.
 *
 * taskVerifications: one row per verifier session the hub launched for a card, in rounds (a round
 * is one finish of the card). sessionId is minted by the hub before the session exists, so it has no
 * foreign key; verdict is null until the session submits one, 'none' when it ended without one.
 *
 * Only adds: three new columns on tasks with defaults, one on agents and one on boardPlans that
 * start null, and two new tables. The down drops all of it and every verdict with it.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "agents" ADD COLUMN "verifierLens" TEXT,
       ADD CONSTRAINT "agents_verifierLens_check"
         CHECK ("verifierLens" IS NULL OR "verifierLens" ~ '^[a-z0-9][a-z0-9-]{0,39}$')`,
  );
  await run(
    transaction,
    `CREATE TABLE "orgSettings" (
       "userId" BIGINT PRIMARY KEY,
       "verifierAgentIds" BIGINT[] NOT NULL DEFAULT '{}',
       "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
       "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
       CONSTRAINT "orgSettings_user_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id")
         ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
  await run(transaction, `ALTER TABLE "boardPlans" ADD COLUMN "verifierAgentIds" BIGINT[]`);
  await run(
    transaction,
    `ALTER TABLE "tasks" ADD COLUMN "verifyLenses" TEXT[] NOT NULL DEFAULT '{}',
       ADD COLUMN "failedVerifications" INTEGER NOT NULL DEFAULT 0,
       ADD COLUMN "timeBoxAt" TIMESTAMPTZ,
       ADD CONSTRAINT "tasks_failedVerifications_check" CHECK ("failedVerifications" >= 0)`,
  );
  await run(
    transaction,
    `CREATE INDEX "tasks_timeBoxAt_idx" ON "tasks" ("timeBoxAt") WHERE "timeBoxAt" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE TABLE "taskVerifications" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "taskId" BIGINT NOT NULL,
       "round" INTEGER NOT NULL,
       "agentId" BIGINT NOT NULL,
       "lens" TEXT NOT NULL,
       "sessionId" UUID NOT NULL UNIQUE,
       "verdict" TEXT,
       "findings" TEXT[] NOT NULL DEFAULT '{}',
       "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
       "decidedAt" TIMESTAMPTZ,
       CONSTRAINT "taskVerifications_verdict_check"
         CHECK ("verdict" IS NULL OR "verdict" IN ('pass', 'fail', 'none')),
       CONSTRAINT "taskVerifications_task_fkey" FOREIGN KEY ("taskId", "userId")
         REFERENCES "tasks" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "taskVerifications_agent_fkey" FOREIGN KEY ("agentId", "userId")
         REFERENCES "agents" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
  await run(
    transaction,
    `CREATE INDEX "taskVerifications_task_idx" ON "taskVerifications" ("taskId", "round")`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `DROP TABLE "taskVerifications"`);
  await run(
    transaction,
    `ALTER TABLE "tasks" DROP CONSTRAINT "tasks_failedVerifications_check",
       DROP COLUMN "verifyLenses", DROP COLUMN "failedVerifications", DROP COLUMN "timeBoxAt"`,
  );
  await run(transaction, `ALTER TABLE "boardPlans" DROP COLUMN "verifierAgentIds"`);
  await run(transaction, `DROP TABLE "orgSettings"`);
  await run(
    transaction,
    `ALTER TABLE "agents" DROP CONSTRAINT "agents_verifierLens_check", DROP COLUMN "verifierLens"`,
  );
};
