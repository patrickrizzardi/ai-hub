import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Files in a session's chat (modules/files/): the PDFs, text files and Office documents the owner
 * attaches to a message, beside the images of migration 88.
 *
 * sessionFiles: one finished file, its original bytes in `data` (what a download returns). `kind`
 * is pdf, text, docx, xlsx or pptx, found from the bytes. A PDF has its page count in `pages` and no
 * `text`; every other kind has `text`, the file as the model reads it (the decoded text, or the
 * Office file converted), at most 256 KiB, and no `pages`. `messageId` and `position` are the
 * message a file rides in and its place among that message's files, null together while it waits.
 * `userId` is held to the session's owner by the same (sessionId, userId) key images use. Read by
 * the file routes and the send path naming their columns, and never by the transcript query, which
 * reads the metadata only.
 *
 * imageUploads and imageUploadChunks carry a file's bytes up as they do an image's: the image-only
 * checks on an upload's type and size are dropped (a file's announced type is a hint, and a file
 * may be up to 20 MiB), and a finished upload names its image (`imageId`) or its file (`fileId`),
 * never both.
 *
 * Up changes no row: the checks it replaces only widen. The down deletes every file upload and
 * drops sessionFiles with every file in it, then puts the image-only checks back.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

const FILE_MAX_BYTES = 20 * 1024 * 1024;
const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const TEXT_MAX_BYTES = 256 * 1024;
const PDF_MAX_PAGES = 100;
const IMAGE_MIMES = `('image/png', 'image/jpeg', 'image/gif', 'image/webp')`;

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "sessionFiles" (
       "id" UUID PRIMARY KEY,
       "sessionId" UUID NOT NULL,
       "userId" BIGINT NOT NULL,
       "name" TEXT NOT NULL,
       "kind" TEXT NOT NULL,
       "mime" TEXT NOT NULL,
       "bytes" INTEGER NOT NULL,
       "pages" INTEGER,
       "text" TEXT,
       "data" BYTEA NOT NULL,
       "messageId" UUID,
       "position" SMALLINT,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "sessionFiles_session_fkey" FOREIGN KEY ("sessionId", "userId")
         REFERENCES "sessions" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "sessionFiles_kind_check" CHECK ("kind" IN ('pdf', 'text', 'docx', 'xlsx', 'pptx')),
       CONSTRAINT "sessionFiles_bytes_check" CHECK (
         "bytes" BETWEEN 1 AND ${FILE_MAX_BYTES} AND octet_length("data") = "bytes"
       ),
       CONSTRAINT "sessionFiles_name_check" CHECK (char_length("name") BETWEEN 1 AND 255),
       CONSTRAINT "sessionFiles_content_check" CHECK (
         ("kind" = 'pdf' AND "text" IS NULL AND "pages" IS NOT NULL AND "pages" BETWEEN 1 AND ${PDF_MAX_PAGES})
         OR ("kind" <> 'pdf' AND "pages" IS NULL AND "text" IS NOT NULL
             AND octet_length("text") <= ${TEXT_MAX_BYTES})
       ),
       CONSTRAINT "sessionFiles_position_check" CHECK (
         ("messageId" IS NULL AND "position" IS NULL) OR ("messageId" IS NOT NULL AND "position" IS NOT NULL AND "position" >= 0)
       )
     )`,
  );
  await run(
    transaction,
    'CREATE INDEX "sessionFiles_session" ON "sessionFiles" ("sessionId", "createdAt", "id")',
  );
  await run(
    transaction,
    `CREATE INDEX "sessionFiles_message" ON "sessionFiles" ("sessionId", "messageId")
       WHERE "messageId" IS NOT NULL`,
  );
  // the sweep of files no message took
  await run(
    transaction,
    `CREATE INDEX "sessionFiles_unsent" ON "sessionFiles" ("createdAt") WHERE "messageId" IS NULL`,
  );

  await run(transaction, 'ALTER TABLE "imageUploads" ADD COLUMN "fileId" UUID');
  await run(
    transaction,
    `ALTER TABLE "imageUploads" ADD CONSTRAINT "imageUploads_file_fkey" FOREIGN KEY ("fileId")
       REFERENCES "sessionFiles" ("id") ON DELETE CASCADE ON UPDATE CASCADE`,
  );
  await run(transaction, 'CREATE INDEX "imageUploads_file" ON "imageUploads" ("fileId")');
  await run(transaction, 'ALTER TABLE "imageUploads" DROP CONSTRAINT "imageUploads_mime_check"');
  await run(transaction, 'ALTER TABLE "imageUploads" DROP CONSTRAINT "imageUploads_bytes_check"');
  await run(
    transaction,
    'ALTER TABLE "imageUploads" DROP CONSTRAINT "imageUploads_finished_check"',
  );
  await run(
    transaction,
    `ALTER TABLE "imageUploads"
       ADD CONSTRAINT "imageUploads_bytes_check" CHECK ("bytes" BETWEEN 1 AND ${FILE_MAX_BYTES}),
       ADD CONSTRAINT "imageUploads_finished_check" CHECK (
         ("imageId" IS NULL AND "fileId" IS NULL)
         OR ("received" = "bytes" AND ("imageId" IS NULL) <> ("fileId" IS NULL))
       )`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  // every upload that is not an image's: finished into a file, or on its way up as one (a file's
  // announced type is a hint, so a file may carry an image type and a size over the image cap)
  await run(
    transaction,
    `DELETE FROM "imageUploads" WHERE "mime" NOT IN ${IMAGE_MIMES} OR "bytes" > ${IMAGE_MAX_BYTES}`,
  );
  await run(transaction, 'DELETE FROM "imageUploads" WHERE "fileId" IS NOT NULL');
  await run(transaction, 'ALTER TABLE "imageUploads" DROP CONSTRAINT "imageUploads_bytes_check"');
  await run(
    transaction,
    'ALTER TABLE "imageUploads" DROP CONSTRAINT "imageUploads_finished_check"',
  );
  await run(transaction, 'ALTER TABLE "imageUploads" DROP COLUMN "fileId"');
  await run(transaction, 'DROP TABLE "sessionFiles"');
  await run(
    transaction,
    `ALTER TABLE "imageUploads"
       ADD CONSTRAINT "imageUploads_mime_check" CHECK ("mime" IN ${IMAGE_MIMES}),
       ADD CONSTRAINT "imageUploads_bytes_check" CHECK ("bytes" BETWEEN 1 AND ${IMAGE_MAX_BYTES}),
       ADD CONSTRAINT "imageUploads_finished_check" CHECK ("imageId" IS NULL OR "received" = "bytes")`,
  );
};
