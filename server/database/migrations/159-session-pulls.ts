import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "sessionPulls" (
       "userId" BIGINT NOT NULL,
       "projectId" BIGINT NOT NULL,
       "prNumber" INTEGER NOT NULL,
       "sessionId" UUID NOT NULL,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "sessionPulls_pkey" PRIMARY KEY ("userId", "projectId", "prNumber"),
       CONSTRAINT "sessionPulls_prNumber_check" CHECK ("prNumber" >= 1),
       CONSTRAINT "sessionPulls_user_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id")
         ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "sessionPulls_project_fkey" FOREIGN KEY ("projectId", "userId")
         REFERENCES "projects" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "sessionPulls_session_fkey" FOREIGN KEY ("sessionId", "userId")
         REFERENCES "sessions" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
  await run(transaction, `CREATE INDEX "sessionPulls_sessionId" ON "sessionPulls" ("sessionId")`);
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `DROP TABLE "sessionPulls"`);
};
