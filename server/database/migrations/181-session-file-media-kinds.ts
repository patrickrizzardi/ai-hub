import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

const OLD_MAX_BYTES = 20 * 1024 * 1024;
const NEW_MAX_BYTES = 50 * 1024 * 1024;
const TEXT_MAX_BYTES = 256 * 1024;
const PDF_MAX_PAGES = 100;

export const up = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `ALTER TABLE "sessionFiles" ADD COLUMN "codec" TEXT`);
  await run(
    transaction,
    `ALTER TABLE "sessionFiles"
       DROP CONSTRAINT "sessionFiles_kind_check",
       DROP CONSTRAINT "sessionFiles_bytes_check",
       DROP CONSTRAINT "sessionFiles_content_check"`,
  );
  await run(
    transaction,
    `ALTER TABLE "sessionFiles"
       ADD CONSTRAINT "sessionFiles_kind_check" CHECK (
         "kind" IN ('pdf', 'text', 'docx', 'xlsx', 'pptx', 'video', 'archive')
       ),
       ADD CONSTRAINT "sessionFiles_bytes_check" CHECK (
         "bytes" BETWEEN 1 AND ${NEW_MAX_BYTES} AND octet_length("data") = "bytes"
       ),
       ADD CONSTRAINT "sessionFiles_content_check" CHECK (
         ("kind" = 'pdf' AND "text" IS NULL AND "pages" IS NOT NULL AND "pages" BETWEEN 1 AND ${PDF_MAX_PAGES})
         OR ("kind" IN ('video', 'archive') AND "text" IS NULL AND "pages" IS NULL)
         OR ("kind" IN ('text', 'docx', 'xlsx', 'pptx') AND "pages" IS NULL AND "text" IS NOT NULL
             AND octet_length("text") <= ${TEXT_MAX_BYTES})
       ),
       ADD CONSTRAINT "sessionFiles_codec_check" CHECK (
         "codec" IS NULL OR ("kind" = 'video' AND char_length("codec") BETWEEN 1 AND 32)
       )`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `DELETE FROM "sessionFiles" WHERE "kind" IN ('video', 'archive')`);
  await run(
    transaction,
    `ALTER TABLE "sessionFiles"
       DROP CONSTRAINT "sessionFiles_codec_check",
       DROP CONSTRAINT "sessionFiles_kind_check",
       DROP CONSTRAINT "sessionFiles_bytes_check",
       DROP CONSTRAINT "sessionFiles_content_check",
       DROP COLUMN "codec"`,
  );
  await run(
    transaction,
    `ALTER TABLE "sessionFiles"
       ADD CONSTRAINT "sessionFiles_kind_check" CHECK ("kind" IN ('pdf', 'text', 'docx', 'xlsx', 'pptx')),
       ADD CONSTRAINT "sessionFiles_bytes_check" CHECK (
         "bytes" BETWEEN 1 AND ${OLD_MAX_BYTES} AND octet_length("data") = "bytes"
       ),
       ADD CONSTRAINT "sessionFiles_content_check" CHECK (
         ("kind" = 'pdf' AND "text" IS NULL AND "pages" IS NOT NULL AND "pages" BETWEEN 1 AND ${PDF_MAX_PAGES})
         OR ("kind" <> 'pdf' AND "pages" IS NULL AND "text" IS NOT NULL
             AND octet_length("text") <= ${TEXT_MAX_BYTES})
       )`,
  );
};
