// cspell:words bytea
import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import type { FileKind, SessionFile } from '../../../shared/validation/SessionFile';
import { ImageError } from '../images/errors';
import { ownedSession } from '../sessions/sessions';
import type { InspectedFile } from './sniff';

/*
 * A session's files (migration 151): the rows behind the file routes (transport/http/files.ts, JSON;
 * images/media.ts, the bytes) and the transcript. The upload that brings a file up is the image
 * upload's (images/store.ts), which calls insertFile when the last chunk is in. Every read and write
 * is scoped to the caller: a file or session that is not the caller's answers the same notFound as
 * one that does not exist. No query reads `data` or `text` but readFile and the send path
 * (files/send.ts); a listing names its columns.
 *
 * A finished file waits, with messageId null, for a message to take it (files/send.ts); until then
 * the owner may delete it, and the chat's list (listFiles) leaves it out. A file no message took is
 * swept a day after it finished (images/store.ts sweepAbandoned).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const FILE_COLUMN_NAMES = [
  'id',
  'sessionId',
  'name',
  'kind',
  'mime',
  'bytes',
  'pages',
  'messageId',
  'createdAt',
];

// The columns a file's view is made of (toFile), never `data` or `text`; with `table`, each qualified.
export const fileColumns = (table?: string): string =>
  FILE_COLUMN_NAMES.map((name) =>
    table === undefined ? `"${name}"` : `"${table}"."${name}"`,
  ).join(', ');

export const FILE_COLUMNS = fileColumns();

export interface FileRow {
  id: string;
  sessionId: string;
  name: string;
  kind: FileKind;
  mime: string;
  bytes: number;
  pages: number | null;
  messageId: string | null;
  createdAt: Date;
}

export const toFile = (row: FileRow): SessionFile => ({
  id: row.id,
  sessionId: row.sessionId,
  name: row.name,
  kind: row.kind,
  mime: row.mime,
  bytes: row.bytes,
  pages: row.pages,
  messageId: row.messageId,
  createdAt: new Date(row.createdAt).toISOString(),
});

const noFile = (): ImageError => new ImageError('No such file', 'notFound');

// The file a finished upload became.
export const fileOfUpload = async (
  fileId: string,
  transaction?: Transaction,
): Promise<SessionFile> => {
  const [row] = await sequelize.query<FileRow>(
    `SELECT ${FILE_COLUMNS} FROM "sessionFiles" WHERE "id" = $1`,
    {
      bind: [fileId],
      type: QueryTypes.SELECT,
      ...(transaction === undefined ? {} : { transaction }),
    },
  );
  if (row === undefined) throw new Error(`Upload's file ${fileId} is missing`);
  return toFile(row);
};

// Stores an upload's inspected bytes as a file of the upload's session and owner, unsent.
export const insertFile = async (
  upload: { sessionId: string; userId: number; name: string },
  inspected: InspectedFile,
  data: Buffer,
  transaction: Transaction,
): Promise<SessionFile> => {
  const [row] = await sequelize.query<FileRow>(
    `INSERT INTO "sessionFiles"
       ("id", "sessionId", "userId", "name", "kind", "mime", "bytes", "pages", "text", "data")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING ${FILE_COLUMNS}`,
    {
      bind: [
        crypto.randomUUID(),
        upload.sessionId,
        upload.userId,
        upload.name,
        inspected.kind,
        inspected.mime,
        data.length,
        inspected.pages,
        inspected.text,
        data,
      ],
      type: QueryTypes.SELECT,
      transaction,
    },
  );
  if (row === undefined) throw new Error('The uploaded file was not stored');
  return toFile(row);
};

// Every file of the caller's session that a message carried: messages oldest first (by the message's
// earliest file), each message's files in the order attached (its `position`), not the order they
// finished uploading in, so a client that fills a message's files from this list shows them as the
// transcript does. One not sent yet is the composer's, not the chat's.
export const listFiles = async (userId: number, sessionId: string): Promise<Array<SessionFile>> => {
  const session = await ownedSession(userId, sessionId);
  const rows = await sequelize.query<FileRow>(
    `SELECT ${FILE_COLUMNS} FROM "sessionFiles"
     WHERE "sessionId" = $1 AND "messageId" IS NOT NULL
     ORDER BY MIN("createdAt") OVER (PARTITION BY "messageId"), "messageId", "position", "id"`,
    { bind: [session.id], type: QueryTypes.SELECT },
  );
  return rows.map(toFile);
};

// Removes the caller's file while no message has taken it.
export const deleteFile = async (userId: number, fileId: string): Promise<void> => {
  if (!UUID.test(fileId)) throw noFile();
  const [row] = await sequelize.query<{ id: string }>(
    `SELECT "id" FROM "sessionFiles" WHERE "id" = $1 AND "userId" = $2`,
    { bind: [fileId, userId], type: QueryTypes.SELECT },
  );
  if (row === undefined) throw noFile();
  const deleted = await sequelize.query<{ id: string }>(
    `DELETE FROM "sessionFiles"
     WHERE "id" = $1 AND "userId" = $2 AND "messageId" IS NULL RETURNING "id"`,
    { bind: [fileId, userId], type: QueryTypes.SELECT },
  );
  if (deleted.length === 0) {
    throw new ImageError('This file is in the conversation now and stays there.', 'conflict');
  }
};

export interface FileDownload {
  name: string;
  kind: FileKind;
  mime: string;
  data: Buffer;
}

// The caller's file's bytes and what a response needs of it; null for one that is not the caller's
// or not there.
export const readFile = async (userId: number, fileId: string): Promise<FileDownload | null> => {
  if (!UUID.test(fileId)) return null;
  const [row] = await sequelize.query<FileDownload>(
    `SELECT "name", "kind", "mime", "data" FROM "sessionFiles" WHERE "id" = $1 AND "userId" = $2`,
    { bind: [fileId, userId], type: QueryTypes.SELECT },
  );
  return row ?? null;
};
