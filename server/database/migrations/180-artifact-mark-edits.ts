import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "artifactMarks"
       ADD COLUMN "deletedAt" TIMESTAMP WITH TIME ZONE,
       ADD COLUMN "deletedBy" TEXT,
       ADD COLUMN "deletionSentAt" TIMESTAMP WITH TIME ZONE,
       ADD COLUMN "editedAt" TIMESTAMP WITH TIME ZONE,
       ADD COLUMN "editedByOwner" BOOLEAN NOT NULL DEFAULT false,
       ADD COLUMN "sentComment" TEXT,
       ADD COLUMN "sentShape" JSONB`,
  );
  await run(
    transaction,
    `UPDATE "artifactMarks"
        SET "sentComment" = "comment", "sentShape" = "shape"
      WHERE "sentAt" IS NOT NULL`,
  );
  await run(
    transaction,
    `ALTER TABLE "artifactMarks"
       ADD CONSTRAINT "artifactMarks_deleted_check" CHECK (
         ("deletedAt" IS NULL) = ("deletedBy" IS NULL)
         AND ("deletionSentAt" IS NULL OR "deletedAt" IS NOT NULL)),
       ADD CONSTRAINT "artifactMarks_sentContent_check" CHECK (
         ("sentAt" IS NULL) = ("sentComment" IS NULL)
         AND ("sentAt" IS NULL) = ("sentShape" IS NULL))`,
  );
  await run(
    transaction,
    `CREATE TABLE "artifactMarkEdits" (
       "id" BIGSERIAL PRIMARY KEY,
       "markId" BIGINT NOT NULL,
       "kind" TEXT NOT NULL,
       "actor" TEXT NOT NULL,
       "shareId" UUID,
       "submissionId" TEXT,
       "comment" TEXT,
       "shape" JSONB,
       "at" TIMESTAMP WITH TIME ZONE NOT NULL,
       "applied" BOOLEAN NOT NULL,
       "refusal" TEXT,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "artifactMarkEdits_kind_check" CHECK (
         "kind" IN ('edit', 'delete', 'undelete')),
       CONSTRAINT "artifactMarkEdits_applied_check" CHECK (
         "applied" = ("refusal" IS NULL)),
       CONSTRAINT "artifactMarkEdits_submission_check" CHECK (
         ("shareId" IS NULL) = ("submissionId" IS NULL)),
       CONSTRAINT "artifactMarkEdits_mark_fkey" FOREIGN KEY ("markId")
         REFERENCES "artifactMarks" ("id") ON DELETE CASCADE,
       CONSTRAINT "artifactMarkEdits_share_fkey" FOREIGN KEY ("shareId")
         REFERENCES "artifactShares" ("id") ON DELETE CASCADE)`,
  );
  await run(
    transaction,
    `CREATE UNIQUE INDEX "artifactMarkEdits_submission_key"
       ON "artifactMarkEdits" ("shareId", "submissionId") WHERE "shareId" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE INDEX "artifactMarkEdits_markId" ON "artifactMarkEdits" ("markId", "at")`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `DROP TABLE "artifactMarkEdits"`);
  await run(transaction, `DELETE FROM "artifactMarks" WHERE "deletedAt" IS NOT NULL`);
  await run(
    transaction,
    `ALTER TABLE "artifactMarks"
       DROP CONSTRAINT "artifactMarks_sentContent_check",
       DROP CONSTRAINT "artifactMarks_deleted_check",
       DROP COLUMN "sentShape",
       DROP COLUMN "sentComment",
       DROP COLUMN "editedByOwner",
       DROP COLUMN "editedAt",
       DROP COLUMN "deletionSentAt",
       DROP COLUMN "deletedBy",
       DROP COLUMN "deletedAt"`,
  );
};
