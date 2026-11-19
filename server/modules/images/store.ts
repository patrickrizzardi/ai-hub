// cspell:words bytea
import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import {
  CreateUploadSchema,
  IMAGE_MAX_BYTES,
  UPLOAD_CHUNK_BYTES,
} from '../../../shared/validation/SessionImage';
import type { ImageMime, SessionImage, Upload } from '../../../shared/validation/SessionImage';
import { ownedSession } from '../sessions/sessions';
import { inspectImage } from './decode';
import { ImageError } from './errors';

/*
 * A session's images and the uploads that bring a user's image up (migration 88), every read and
 * write scoped to the caller: an upload, an image or a session that is not the caller's answers the
 * same notFound as one that does not exist. The routes are transport/http/images.ts (JSON) and
 * media.ts (the bytes).
 *
 * An upload is announced (createUpload) with its name, type and size, then sent in chunks in order
 * (putChunk), each at the offset the upload has reached, so a client that lost a chunk asks where
 * the upload is (findUpload) and sends from there. Each chunk is a row of its own; the one that
 * completes the upload joins them in SQL (string_agg, in offset order), and the joined bytes must
 * then decode as an image of the type announced (decode.ts), outside the transaction that locks the
 * upload. That chunk's answer is the image, the chunks are deleted and the upload names its image
 * from then on: asked where it is, or sent any chunk again, it answers the image, so a client that
 * lost the last answer still gets it. A refused image takes its upload with it. A user has at most
 * UPLOADS_PER_USER uploads unfinished at once.
 *
 * Bytes are never appended to a growing value in place, which rewrites the whole row per chunk
 * (`git log --grep=chunked`), and no query here reads `data` but those that need it (readImage,
 * claimImages in send.ts, finish): a listing names its columns.
 *
 * A user's finished image waits, with messageId null, for a message to take it (send.ts); until
 * then the owner may delete it, which deletes the upload that named it, and the gallery
 * (listImages) leaves it out. An upload is swept a day after it began, finished or not (a finished
 * one's image stays), and an image no message took a day after it finished (sweepAbandoned, run by
 * the hub at start and every hour, main.ts).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (id: string): boolean => UUID.test(id);

// How long an unfinished upload, or an image no message took, is kept.
export const ABANDONED_AFTER_MS = 24 * 60 * 60 * 1000;

const IMAGE_COLUMN_NAMES = [
  'id',
  'sessionId',
  'source',
  'name',
  'mime',
  'bytes',
  'width',
  'height',
  'path',
  'messageId',
  'forwardedFromImageId',
  'forwardedBySessionId',
  'forwardedByAgentName',
  'createdAt',
];

// The columns an image's view is made of (toImage), never `data`; with `table`, each qualified.
export const imageColumns = (table?: string): string =>
  IMAGE_COLUMN_NAMES.map((name) =>
    table === undefined ? `"${name}"` : `"${table}"."${name}"`,
  ).join(', ');

export const IMAGE_COLUMNS = imageColumns();

export interface ImageRow {
  id: string;
  sessionId: string;
  source: 'user' | 'agent' | 'forward';
  name: string;
  mime: ImageMime;
  bytes: number;
  width: number;
  height: number;
  path: string | null;
  messageId: string | null;
  forwardedFromImageId: string | null;
  forwardedBySessionId: string | null;
  forwardedByAgentName: string | null;
  createdAt: Date;
}

export const toImage = (row: ImageRow): SessionImage => ({
  id: row.id,
  sessionId: row.sessionId,
  source: row.source,
  name: row.name,
  mime: row.mime,
  bytes: row.bytes,
  width: row.width,
  height: row.height,
  path: row.path,
  messageId: row.messageId,
  forwardedFromImageId: row.forwardedFromImageId,
  forwardedBySessionId: row.forwardedBySessionId,
  forwardedByAgentName: row.forwardedByAgentName,
  createdAt: new Date(row.createdAt).toISOString(),
});

interface UploadRow {
  id: string;
  sessionId: string;
  userId: number;
  name: string;
  mime: ImageMime;
  bytes: number;
  received: number;
  imageId: string | null;
}

const toUpload = ({ id, received, bytes }: UploadRow): Upload => ({ id, received, bytes });

const noUpload = (): ImageError => new ImageError('No such upload', 'notFound');
const noImage = (): ImageError => new ImageError('No such image', 'notFound');

const select = async <Row extends object>(
  sql: string,
  bind: Array<unknown>,
  transaction?: Transaction,
): Promise<Array<Row>> =>
  sequelize.query<Row>(sql, {
    bind,
    type: QueryTypes.SELECT,
    ...(transaction === undefined ? {} : { transaction }),
  });

// The sentence a refused announcement gets: what the owner can change, in words.
const refusalOf = (issues: ReadonlyArray<v.BaseIssue<unknown>>): string => {
  const field = v.getDotPath(issues[0] ?? ({} as v.BaseIssue<unknown>));
  if (field === 'mime') return 'Only PNG, JPEG, GIF and WebP images can be attached.';
  if (field === 'bytes') return 'An image can be at most 10 MB.';
  return 'An image needs a name of at most 255 characters.';
};

// The image a finished upload became.
const imageOfUpload = async (imageId: string, transaction?: Transaction): Promise<SessionImage> => {
  const [row] = await select<ImageRow>(
    `SELECT ${IMAGE_COLUMNS} FROM "sessionImages" WHERE "id" = $1`,
    [imageId],
    transaction,
  );
  if (row === undefined) throw new Error(`Upload's image ${imageId} is missing`);
  return toImage(row);
};

// How many unfinished uploads one user may have at once.
export const UPLOADS_PER_USER = 16;

/*
 * Starts an upload into the caller's own session; nothing has arrived yet. A user has at most
 * UPLOADS_PER_USER unfinished at once, counted with the user's row locked so two starts cannot
 * both take the last place.
 */
export const createUpload = async (
  userId: number,
  sessionId: string,
  body: unknown,
): Promise<Upload> => {
  const session = await ownedSession(userId, sessionId);
  const parsed = v.safeParse(CreateUploadSchema, body);
  if (!parsed.success) throw new ImageError(refusalOf(parsed.issues), 'invalid');
  const { name, mime, bytes } = parsed.output;
  const id = crypto.randomUUID();
  await sequelize.transaction(async (transaction) => {
    await sequelize.query(`SELECT 1 FROM "users" WHERE "id" = $1 FOR UPDATE`, {
      bind: [userId],
      transaction,
    });
    const [open] = await select<{ n: number }>(
      `SELECT count(*)::int AS "n" FROM "imageUploads" WHERE "userId" = $1 AND "imageId" IS NULL`,
      [userId],
      transaction,
    );
    if ((open?.n ?? 0) >= UPLOADS_PER_USER) {
      throw new ImageError(
        `You have ${UPLOADS_PER_USER} images still uploading. Let them finish, or remove some, before adding more.`,
        'conflict',
      );
    }
    await sequelize.query(
      `INSERT INTO "imageUploads" ("id", "sessionId", "userId", "name", "mime", "bytes")
       VALUES ($1, $2, $3, $4, $5, $6)`,
      { bind: [id, session.id, userId, name, mime, bytes], transaction },
    );
  });
  return { id, received: 0, bytes };
};

// Where the caller's upload is: how many bytes have arrived, or the image it became. One whose
// bytes have all arrived and whose finish was cut off is finished here, so a resume gets its image.
export const findUpload = async (
  userId: number,
  uploadId: string,
): Promise<{ upload: Upload } | { image: SessionImage }> => {
  if (!isUuid(uploadId)) throw noUpload();
  const [row] = await select<UploadRow>(
    `SELECT "id", "sessionId", "userId", "name", "mime", "received", "bytes", "imageId"
     FROM "imageUploads" WHERE "id" = $1 AND "userId" = $2`,
    [uploadId, userId],
  );
  if (row === undefined) throw noUpload();
  if (row.imageId !== null) return { image: await imageOfUpload(row.imageId) };
  // oxlint-disable-next-line typescript/no-use-before-define -- defined below, called at run time
  if (row.received === row.bytes) return { image: await finish(row) };
  return { upload: toUpload(row) };
};

// Abandons the caller's unfinished upload and what has arrived of it. A finished one is its image
// now, which DELETE /images/:id removes.
export const deleteUpload = async (userId: number, uploadId: string): Promise<void> => {
  if (!isUuid(uploadId)) throw noUpload();
  const rows = await select<{ id: string }>(
    `DELETE FROM "imageUploads" WHERE "id" = $1 AND "userId" = $2 AND "imageId" IS NULL
     RETURNING "id"`,
    [uploadId, userId],
  );
  if (rows.length === 0) throw noUpload();
};

/*
 * What a chunk did: moved the upload on (upload), finished it (image), or arrived at an offset the
 * upload is not at (behind; nothing was stored, and `upload` says where it is).
 */
export type ChunkOutcome =
  | { kind: 'upload'; upload: Upload }
  | { kind: 'image'; image: SessionImage }
  | { kind: 'behind'; upload: Upload };

const deleteUploadRow = async (uploadId: string, transaction: Transaction): Promise<void> => {
  await sequelize.query(`DELETE FROM "imageUploads" WHERE "id" = $1`, {
    bind: [uploadId],
    transaction,
  });
};

/*
 * Makes the upload whose bytes have all arrived into its image: joins the chunks and decodes them
 * with no lock held (a decode takes up to a few hundred ms, decode.ts), then, with the upload's row
 * locked again, stores the image, or deletes the upload when the bytes are refused. An upload that
 * another request finished meanwhile answers its image; one deleted meanwhile is notFound.
 */
const finish = async (upload: UploadRow): Promise<SessionImage> => {
  const [joined] = await select<{ data: Buffer | null }>(
    `SELECT string_agg("data", ''::bytea ORDER BY "offset") AS "data"
     FROM "imageUploadChunks" WHERE "uploadId" = $1`,
    [upload.id],
  );
  const data = joined?.data ?? null;
  const inspected =
    data === null || data.length !== upload.bytes
      ? null
      : await inspectImage(data).catch((error: unknown) => {
          if (error instanceof ImageError) return error;
          throw error;
        });
  const outcome = await sequelize.transaction(
    async (transaction): Promise<SessionImage | ImageError> => {
      const [now] = await select<UploadRow>(
        `SELECT "id", "imageId" FROM "imageUploads" WHERE "id" = $1 FOR UPDATE`,
        [upload.id],
        transaction,
      );
      if (now === undefined) throw noUpload();
      if (now.imageId !== null) return imageOfUpload(now.imageId, transaction);
      // the chunks were counted into `received` as they came, so this is the hub's own bug
      if (data === null || inspected === null) {
        throw new Error(`Upload ${upload.id} joined ${data?.length ?? 0} of ${upload.bytes} bytes`);
      }
      if (inspected instanceof ImageError) {
        await deleteUploadRow(upload.id, transaction);
        return inspected;
      }
      if (inspected.mime !== upload.mime) {
        await deleteUploadRow(upload.id, transaction);
        return new ImageError(
          `This file is not the ${upload.mime.slice('image/'.length).toUpperCase()} image its type says it is.`,
          'invalid',
        );
      }
      const [row] = await select<ImageRow>(
        `INSERT INTO "sessionImages"
           ("id", "sessionId", "userId", "source", "name", "mime", "bytes", "width", "height", "data")
         VALUES ($1, $2, $3, 'user', $4, $5, $6, $7, $8, $9)
         RETURNING ${IMAGE_COLUMNS}`,
        [
          crypto.randomUUID(),
          upload.sessionId,
          upload.userId,
          upload.name,
          inspected.mime,
          upload.bytes,
          inspected.width,
          inspected.height,
          data,
        ],
        transaction,
      );
      if (row === undefined) throw new Error(`Upload ${upload.id}'s image was not stored`);
      await sequelize.query(`DELETE FROM "imageUploadChunks" WHERE "uploadId" = $1`, {
        bind: [upload.id],
        transaction,
      });
      await sequelize.query(`UPDATE "imageUploads" SET "imageId" = $2 WHERE "id" = $1`, {
        bind: [upload.id, row.id],
        transaction,
      });
      return toImage(row);
    },
  );
  if (outcome instanceof ImageError) throw outcome;
  return outcome;
};

/*
 * Stores one chunk of the caller's upload at `offset`, which must be where the upload is (received):
 * one transaction with the upload's row locked, so two chunks for one upload are taken one after
 * the other and a second copy of a chunk finds the upload moved on (behind). A chunk is 1 byte to
 * UPLOAD_CHUNK_BYTES and may not run past the size announced. The chunk that completes the upload
 * finishes it after that transaction (finish); a refused image is an ImageError (invalid), its
 * upload deleted. A chunk for an upload whose bytes have all arrived stores nothing and finishes
 * it, or answers the image it became: a client that lost the last answer, or whose finish was cut
 * off, gets the image by sending any chunk again.
 */
export const putChunk = async (
  userId: number,
  uploadId: string,
  offset: number,
  chunk: Uint8Array,
): Promise<ChunkOutcome> => {
  if (!isUuid(uploadId)) throw noUpload();
  const stored = await sequelize.transaction(
    async (transaction): Promise<ChunkOutcome | ImageError | UploadRow> => {
      const [upload] = await select<UploadRow>(
        `SELECT "id", "sessionId", "userId", "name", "mime", "bytes", "received", "imageId"
         FROM "imageUploads" WHERE "id" = $1 AND "userId" = $2 FOR UPDATE`,
        [uploadId, userId],
        transaction,
      );
      if (upload === undefined) throw noUpload();
      if (upload.imageId !== null) {
        return { kind: 'image', image: await imageOfUpload(upload.imageId, transaction) };
      }
      if (upload.received === upload.bytes) return upload;
      if (offset !== upload.received) return { kind: 'behind', upload: toUpload(upload) };
      if (chunk.length === 0 || chunk.length > UPLOAD_CHUNK_BYTES) {
        return new ImageError('A chunk is 1 byte to 512 KB.', 'invalid');
      }
      if (offset + chunk.length > upload.bytes) {
        return new ImageError('This chunk runs past the size the upload announced.', 'invalid');
      }
      await sequelize.query(
        `INSERT INTO "imageUploadChunks" ("uploadId", "offset", "data") VALUES ($1, $2, $3)`,
        { bind: [upload.id, offset, Buffer.from(chunk)], transaction },
      );
      const received = offset + chunk.length;
      await sequelize.query(`UPDATE "imageUploads" SET "received" = $2 WHERE "id" = $1`, {
        bind: [upload.id, received],
        transaction,
      });
      if (received < upload.bytes) {
        return { kind: 'upload', upload: { id: upload.id, received, bytes: upload.bytes } };
      }
      return { ...upload, received };
    },
  );
  if (stored instanceof ImageError) throw stored;
  if ('kind' in stored) return stored;
  return { kind: 'image', image: await finish(stored) };
};

// Every image of the caller's session that is in its chat, oldest first: the agent's, and the
// user's that a message took. One not sent yet is the composer's, not the chat's.
export const listImages = async (
  userId: number,
  sessionId: string,
): Promise<Array<SessionImage>> => {
  const session = await ownedSession(userId, sessionId);
  const rows = await select<ImageRow>(
    `SELECT ${IMAGE_COLUMNS} FROM "sessionImages"
     WHERE "sessionId" = $1 AND ("source" = 'agent' OR "messageId" IS NOT NULL)
     ORDER BY "createdAt", "id"`,
    [session.id],
  );
  return rows.map(toImage);
};

// Removes the caller's image while no message has taken it: an agent's image, or one sent, stays.
export const deleteImage = async (userId: number, imageId: string): Promise<void> => {
  if (!isUuid(imageId)) throw noImage();
  const [row] = await select<{ source: string; messageId: string | null }>(
    `SELECT "source", "messageId" FROM "sessionImages" WHERE "id" = $1 AND "userId" = $2`,
    [imageId, userId],
  );
  if (row === undefined) throw noImage();
  const deleted = await select<{ id: string }>(
    `DELETE FROM "sessionImages"
     WHERE "id" = $1 AND "userId" = $2 AND "source" = 'user' AND "messageId" IS NULL
     RETURNING "id"`,
    [imageId, userId],
  );
  if (deleted.length === 0) {
    throw new ImageError('This image is in the conversation now and stays there.', 'conflict');
  }
};

// The caller's image's bytes and their type; null for one that is not the caller's or not there.
export const readImage = async (
  userId: number,
  imageId: string,
): Promise<{ mime: ImageMime; data: Buffer } | null> => {
  if (!isUuid(imageId)) return null;
  const [row] = await select<{ mime: ImageMime; data: Buffer }>(
    `SELECT "mime", "data" FROM "sessionImages" WHERE "id" = $1 AND "userId" = $2`,
    [imageId, userId],
  );
  return row ?? null;
};

/*
 * Stores an image an agent shared (share.ts), already inspected, in its session, as the session's
 * owner's; `path` is where the agent saved it.
 */
export const storeAgentImage = async (input: {
  sessionId: string;
  userId: number;
  name: string;
  path: string;
  mime: ImageMime;
  width: number;
  height: number;
  data: Buffer;
}): Promise<SessionImage> => {
  if (input.data.length > IMAGE_MAX_BYTES) {
    throw new ImageError('An image can be at most 10 MB.', 'invalid');
  }
  const [row] = await select<ImageRow>(
    `INSERT INTO "sessionImages"
       ("id", "sessionId", "userId", "source", "name", "mime", "bytes", "width", "height", "path",
        "data")
     VALUES ($1, $2, $3, 'agent', $4, $5, $6, $7, $8, $9, $10)
     RETURNING ${IMAGE_COLUMNS}`,
    [
      crypto.randomUUID(),
      input.sessionId,
      input.userId,
      input.name,
      input.mime,
      input.data.length,
      input.width,
      input.height,
      input.path,
      input.data,
    ],
  );
  if (row === undefined) throw new Error('The shared image was not stored');
  return toImage(row);
};

// Deletes uploads started before `now - ABANDONED_AFTER_MS`, and user images and forwards made
// before then that no message took; answers how many of each went.
export const sweepAbandoned = async (
  now: Date = new Date(),
): Promise<{ uploads: number; images: number }> => {
  const before = new Date(now.getTime() - ABANDONED_AFTER_MS);
  const uploads = await select<{ id: string }>(
    `DELETE FROM "imageUploads" WHERE "createdAt" < $1 RETURNING "id"`,
    [before],
  );
  const images = await select<{ id: string }>(
    `DELETE FROM "sessionImages"
     WHERE "source" IN ('user', 'forward') AND "messageId" IS NULL AND "createdAt" < $1
     RETURNING "id"`,
    [before],
  );
  return { uploads: uploads.length, images: images.length };
};

const SWEEP_EVERY_MS = 60 * 60 * 1000;

// Sweeps now and every hour (sweepAbandoned); a sweep that fails is logged and the next one tries
// again. Returns the stop.
export const startImageSweep = (): (() => void) => {
  const sweep = (): void => {
    sweepAbandoned()
      .then(({ uploads, images }) => {
        if (uploads + images > 0) {
          console.warn(`Swept ${uploads} unfinished upload(s) and ${images} unsent image(s)`);
        }
      })
      .catch((error: unknown) => {
        console.error('Sweeping abandoned image uploads failed', error);
      });
  };
  sweep();
  const timer = setInterval(sweep, SWEEP_EVERY_MS);
  timer.unref();
  return () => {
    clearInterval(timer);
  };
};
