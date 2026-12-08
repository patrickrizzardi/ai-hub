import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

const VIDEO_MAX_BYTES = 50 * 1024 * 1024;
const SCREENSHOT_MAX_BYTES = 10 * 1024 * 1024;

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "artifactFrameRevisions" DROP CONSTRAINT "artifactFrameRevisions_kind_check"`,
  );
  await run(
    transaction,
    `ALTER TABLE "artifactFrameRevisions" ADD CONSTRAINT "artifactFrameRevisions_kind_check"
       CHECK ("kind" IN ('html', 'markdown', 'video', 'screenshot'))`,
  );

  await run(
    transaction,
    `CREATE TABLE "artifactProofs" (
       "artifactId" UUID PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "sessionId" UUID,
       "prNumber" INTEGER,
       "prHeadSha" TEXT,
       "recordedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "prClosedAt" TIMESTAMP WITH TIME ZONE,
       CONSTRAINT "artifactProofs_prNumber_check" CHECK ("prNumber" IS NULL OR "prNumber" >= 1),
       CONSTRAINT "artifactProofs_prHeadSha_check" CHECK (
         "prHeadSha" IS NULL OR "prHeadSha" ~ '^[0-9a-f]{7,64}$'),
       CONSTRAINT "artifactProofs_prClosedAt_check" CHECK (
         "prClosedAt" IS NULL OR "prNumber" IS NOT NULL),
       CONSTRAINT "artifactProofs_artifact_fkey" FOREIGN KEY ("artifactId", "userId")
         REFERENCES "artifacts" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "artifactProofs_session_fkey" FOREIGN KEY ("sessionId", "userId")
         REFERENCES "sessions" ("id", "userId") ON DELETE SET NULL ("sessionId") ON UPDATE CASCADE
     )`,
  );
  await run(
    transaction,
    `CREATE INDEX "artifactProofs_prNumber" ON "artifactProofs" ("prNumber")
       WHERE "prNumber" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE INDEX "artifactProofs_sessionId" ON "artifactProofs" ("sessionId")
       WHERE "sessionId" IS NOT NULL`,
  );

  await run(
    transaction,
    `CREATE TABLE "artifactProofMedia" (
       "id" UUID PRIMARY KEY,
       "artifactId" UUID NOT NULL,
       "userId" BIGINT NOT NULL,
       "kind" TEXT NOT NULL,
       "mime" TEXT NOT NULL,
       "bytes" BIGINT NOT NULL,
       "sha256" TEXT NOT NULL,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "artifactProofMedia_kind_check" CHECK (
         ("kind" = 'video' AND "mime" IN ('video/mp4', 'video/webm')
            AND "bytes" BETWEEN 1 AND ${VIDEO_MAX_BYTES})
         OR ("kind" = 'screenshot' AND "mime" IN ('image/png', 'image/jpeg', 'image/webp')
            AND "bytes" BETWEEN 1 AND ${SCREENSHOT_MAX_BYTES})),
       CONSTRAINT "artifactProofMedia_sha256_check" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
       CONSTRAINT "artifactProofMedia_artifact_fkey" FOREIGN KEY ("artifactId", "userId")
         REFERENCES "artifacts" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
  await run(
    transaction,
    `CREATE INDEX "artifactProofMedia_artifactId" ON "artifactProofMedia" ("artifactId")`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `DELETE FROM "artifacts" WHERE "id" IN (SELECT "artifactId" FROM "artifactProofs")`,
  );
  await run(transaction, `DROP TABLE "artifactProofMedia"`);
  await run(transaction, `DROP TABLE "artifactProofs"`);
  await run(
    transaction,
    `ALTER TABLE "artifactFrameRevisions" DROP CONSTRAINT "artifactFrameRevisions_kind_check"`,
  );
  await run(
    transaction,
    `ALTER TABLE "artifactFrameRevisions" ADD CONSTRAINT "artifactFrameRevisions_kind_check"
       CHECK ("kind" IN ('html', 'markdown'))`,
  );
};
