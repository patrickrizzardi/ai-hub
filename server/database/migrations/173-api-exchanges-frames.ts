import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

const API_EXCHANGES_MAX_BYTES = 4 * 1024 * 1024;

const replaceKindCheck = async (transaction: Transaction, kinds: string): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "artifactFrameRevisions" DROP CONSTRAINT "artifactFrameRevisions_kind_check"`,
  );
  await run(
    transaction,
    `ALTER TABLE "artifactFrameRevisions" ADD CONSTRAINT "artifactFrameRevisions_kind_check"
       CHECK ("kind" IN (${kinds}))`,
  );
};

const replaceMediaCheck = async (transaction: Transaction, extra: string): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "artifactProofMedia" DROP CONSTRAINT "artifactProofMedia_kind_check"`,
  );
  await run(
    transaction,
    `ALTER TABLE "artifactProofMedia" ADD CONSTRAINT "artifactProofMedia_kind_check" CHECK (
       ("kind" = 'video' AND "mime" IN ('video/mp4', 'video/webm')
          AND "bytes" BETWEEN 1 AND ${50 * 1024 * 1024})
       OR ("kind" = 'screenshot' AND "mime" IN ('image/png', 'image/jpeg', 'image/webp')
          AND "bytes" BETWEEN 1 AND ${10 * 1024 * 1024})${extra})`,
  );
};

export const up = async (transaction: Transaction): Promise<void> => {
  await replaceKindCheck(
    transaction,
    `'html', 'markdown', 'video', 'screenshot', 'repo', 'api-exchanges'`,
  );
  await replaceMediaCheck(
    transaction,
    `
       OR ("kind" = 'api-exchanges' AND "mime" = 'application/json'
          AND "bytes" BETWEEN 1 AND ${API_EXCHANGES_MAX_BYTES})`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `DELETE FROM "artifacts" WHERE "id" IN (
       SELECT "artifactId" FROM "artifactFrameRevisions" WHERE "kind" = 'api-exchanges')`,
  );
  await replaceKindCheck(transaction, `'html', 'markdown', 'video', 'screenshot', 'repo'`);
  await replaceMediaCheck(transaction, '');
};
