import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "proofSetupPhases" (
       "id" BIGSERIAL PRIMARY KEY,
       "sessionId" UUID NOT NULL
         REFERENCES "sessions" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
       "driveId" UUID REFERENCES "browserDrives" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
       "phase" TEXT NOT NULL,
       "toolUseId" TEXT,
       "startedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "durationMs" INTEGER,
       "isError" BOOLEAN NOT NULL DEFAULT false,
       "reason" TEXT,
       CONSTRAINT "proofSetupPhases_phase_check" CHECK (
         "phase" IN ('services_start', 'database_create', 'database_migrate', 'server_start',
                     'seed')),
       CONSTRAINT "proofSetupPhases_durationMs_check" CHECK (
         "durationMs" IS NULL OR "durationMs" >= 0),
       CONSTRAINT "proofSetupPhases_measured_check" CHECK (
         ("durationMs" IS NULL) = ("toolUseId" IS NULL)),
       CONSTRAINT "proofSetupPhases_reason_check" CHECK (
         ("durationMs" IS NULL) = ("reason" IS NOT NULL)),
       CONSTRAINT "proofSetupPhases_notMeasured_drive_check" CHECK (
         "durationMs" IS NOT NULL OR "driveId" IS NOT NULL),
       CONSTRAINT "proofSetupPhases_session_toolUse_key" UNIQUE ("sessionId", "toolUseId")
     )`,
  );
  await run(
    transaction,
    `CREATE UNIQUE INDEX "proofSetupPhases_notMeasured_key"
       ON "proofSetupPhases" ("driveId", "phase") WHERE "durationMs" IS NULL`,
  );
  await run(
    transaction,
    `CREATE INDEX "proofSetupPhases_driveId" ON "proofSetupPhases" ("driveId")
       WHERE "driveId" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE INDEX "proofSetupPhases_unclaimed" ON "proofSetupPhases" ("sessionId")
       WHERE "driveId" IS NULL`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `DROP TABLE "proofSetupPhases"`);
};
