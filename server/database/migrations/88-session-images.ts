import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Images in a session's chat (modules/images/): the ones the owner attaches to a message and the
 * ones an agent shares with share_image, and the uploads that bring a user's image up in chunks.
 *
 * sessionImages: one finished image, its bytes in `data`. Read only by the image routes and the
 * send path, always naming its columns, never by the transcript query, which joins the metadata
 * by messageId. `userId` is the session's owner, held to it by the (sessionId, userId) key of
 * sessions, so an image can never sit in one user's session as another's. `source` is user or
 * agent; an agent's image has the `path` it was shared from, a user's has none. `messageId` is the
 * uuid of the transcript message a user's image rides in, null until a message takes it;
 * `position` its place among that message's images from 0, null exactly when messageId is. `bytes` is the length of `data`, checked.
 * PNG, JPEG, GIF and WebP only, at most 10 MiB.
 *
 * imageUploads: a user's image on its way up: the size and type it was announced with, and how
 * many bytes have arrived. imageUploadChunks holds those bytes, one row per chunk at its offset
 * (at most 512 KiB each), until the last one arrives and the chunks are joined into an image; the
 * chunks are then deleted and the upload names its image (`imageId`), so a client that lost the
 * last answer still learns what its upload became. An upload is swept a day after it started,
 * finished or not; the sweep leaves a finished upload's image.
 *
 * Deleting a session deletes its images and uploads, deleting an image deletes the upload that
 * names it, and an upload's delete takes its chunks.
 *
 * Only adds: three tables. The down drops them, and every image with them.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

const MIMES = `('image/png', 'image/jpeg', 'image/gif', 'image/webp')`;
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_CHUNK = 512 * 1024;

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "sessionImages" (
       "id" UUID PRIMARY KEY,
       "sessionId" UUID NOT NULL,
       "userId" BIGINT NOT NULL,
       "source" TEXT NOT NULL,
       "name" TEXT NOT NULL,
       "mime" TEXT NOT NULL,
       "bytes" INTEGER NOT NULL,
       "width" INTEGER NOT NULL,
       "height" INTEGER NOT NULL,
       "path" TEXT,
       "messageId" UUID,
       "position" SMALLINT,
       "data" BYTEA NOT NULL,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "sessionImages_session_fkey" FOREIGN KEY ("sessionId", "userId")
         REFERENCES "sessions" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "sessionImages_source_check" CHECK (
         ("source" = 'user' AND "path" IS NULL) OR ("source" = 'agent' AND "path" IS NOT NULL)
       ),
       CONSTRAINT "sessionImages_mime_check" CHECK ("mime" IN ${MIMES}),
       CONSTRAINT "sessionImages_bytes_check" CHECK (
         "bytes" BETWEEN 1 AND ${MAX_BYTES} AND octet_length("data") = "bytes"
       ),
       CONSTRAINT "sessionImages_size_check" CHECK ("width" > 0 AND "height" > 0),
       CONSTRAINT "sessionImages_name_check" CHECK (char_length("name") BETWEEN 1 AND 255),
       CONSTRAINT "sessionImages_position_check" CHECK (
         ("messageId" IS NULL AND "position" IS NULL) OR ("messageId" IS NOT NULL AND "position" IS NOT NULL AND "position" >= 0)
       )
     )`,
  );
  // the gallery's list, oldest first, and the transcript's join by message
  await run(
    transaction,
    'CREATE INDEX "sessionImages_session" ON "sessionImages" ("sessionId", "createdAt", "id")',
  );
  await run(
    transaction,
    `CREATE INDEX "sessionImages_message" ON "sessionImages" ("sessionId", "messageId")
       WHERE "messageId" IS NOT NULL`,
  );
  // the sweep of images no message took
  await run(
    transaction,
    `CREATE INDEX "sessionImages_unsent" ON "sessionImages" ("createdAt")
       WHERE "source" = 'user' AND "messageId" IS NULL`,
  );
  await run(
    transaction,
    `CREATE TABLE "imageUploads" (
       "id" UUID PRIMARY KEY,
       "sessionId" UUID NOT NULL,
       "userId" BIGINT NOT NULL,
       "name" TEXT NOT NULL,
       "mime" TEXT NOT NULL,
       "bytes" INTEGER NOT NULL,
       "received" INTEGER NOT NULL DEFAULT 0,
       "imageId" UUID,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "imageUploads_session_fkey" FOREIGN KEY ("sessionId", "userId")
         REFERENCES "sessions" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "imageUploads_image_fkey" FOREIGN KEY ("imageId")
         REFERENCES "sessionImages" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "imageUploads_finished_check" CHECK ("imageId" IS NULL OR "received" = "bytes"),
       CONSTRAINT "imageUploads_mime_check" CHECK ("mime" IN ${MIMES}),
       CONSTRAINT "imageUploads_bytes_check" CHECK ("bytes" BETWEEN 1 AND ${MAX_BYTES}),
       CONSTRAINT "imageUploads_received_check" CHECK ("received" BETWEEN 0 AND "bytes"),
       CONSTRAINT "imageUploads_name_check" CHECK (char_length("name") BETWEEN 1 AND 255)
     )`,
  );
  await run(transaction, 'CREATE INDEX "imageUploads_session" ON "imageUploads" ("sessionId")');
  await run(transaction, 'CREATE INDEX "imageUploads_image" ON "imageUploads" ("imageId")');
  // the sweep of uploads left unfinished
  await run(transaction, 'CREATE INDEX "imageUploads_createdAt" ON "imageUploads" ("createdAt")');
  await run(
    transaction,
    `CREATE TABLE "imageUploadChunks" (
       "uploadId" UUID NOT NULL,
       "offset" INTEGER NOT NULL,
       "data" BYTEA NOT NULL,
       PRIMARY KEY ("uploadId", "offset"),
       CONSTRAINT "imageUploadChunks_upload_fkey" FOREIGN KEY ("uploadId")
         REFERENCES "imageUploads" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "imageUploadChunks_offset_check" CHECK ("offset" >= 0),
       CONSTRAINT "imageUploadChunks_data_check" CHECK (octet_length("data") BETWEEN 1 AND ${MAX_CHUNK})
     )`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, 'DROP TABLE "imageUploadChunks"');
  await run(transaction, 'DROP TABLE "imageUploads"');
  await run(transaction, 'DROP TABLE "sessionImages"');
};
