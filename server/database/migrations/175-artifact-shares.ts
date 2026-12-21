import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "artifactShares" (
       "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
       "linkId" TEXT NOT NULL,
       "artifactId" UUID NOT NULL,
       "userId" BIGINT NOT NULL,
       "access" TEXT NOT NULL,
       "emails" TEXT[] NOT NULL DEFAULT '{}',
       "pinnedVersion" INTEGER,
       "publishedVersion" INTEGER,
       "lastPublishError" TEXT,
       "expiresAt" TIMESTAMP WITH TIME ZONE,
       "revokedAt" TIMESTAMP WITH TIME ZONE,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "artifactShares_linkId_key" UNIQUE ("linkId"),
       CONSTRAINT "artifactShares_linkId_check" CHECK ("linkId" ~ '^[A-Za-z0-9_-]{22}$'),
       CONSTRAINT "artifactShares_access_check" CHECK ("access" IN ('public', 'email')),
       CONSTRAINT "artifactShares_emails_check" CHECK (
         ("access" = 'email') = (cardinality("emails") > 0)),
       CONSTRAINT "artifactShares_pinnedVersion_check" CHECK (
         "pinnedVersion" IS NULL OR "pinnedVersion" >= 1),
       CONSTRAINT "artifactShares_artifact_fkey" FOREIGN KEY ("artifactId", "userId")
         REFERENCES "artifacts" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
  await run(
    transaction,
    `CREATE INDEX "artifactShares_artifactId_idx" ON "artifactShares" ("artifactId")`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `DROP TABLE "artifactShares"`);
};
