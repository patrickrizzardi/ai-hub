import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Room in sessionFiles for what an agent shares beyond the owner's attachable kinds (migration 151):
 * `video` (an MP4, WebM or QuickTime movie) and `archive` (a zip, tar, gzip, bzip2, xz or 7z
 * download). Neither goes to the model, so neither has `text` or `pages`; a video may name its
 * `codec`, the new column. Both exist only as `agent` files (the checks below cannot tie a kind to a
 * source, so files/sniff.ts and images/pass.ts keep an upload and a forward to the old five).
 *
 * Three checks are redefined to take them, each only widened:
 *  - sessionFiles_kind_check takes the two kinds;
 *  - sessionFiles_bytes_check: a file may be up to 50 MiB, the video cap (a PDF and an Office file
 *    stay at 20 MiB in the code that takes them);
 *  - sessionFiles_content_check: video and archive carry no text and no pages, as the other kinds'
 *    halves are unchanged.
 * No row changes. The down deletes every video and archive, which the schema before has no place
 * for, then puts the three checks back and drops the column.
 */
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
