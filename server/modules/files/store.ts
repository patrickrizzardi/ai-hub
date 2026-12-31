// cspell:words bytea
import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import type { FileKind, SessionFile } from '../../../shared/validation/SessionFile';
import { ImageError } from '../images/errors';
import { sessionsInHandOffChain } from '../sessions';
import { ownedSession } from '../sessions/sessions';
import type { InspectedFile } from './sniff';
import { UUID_PATTERN } from '../../../shared/utils/patterns';

/*
 * A session's files (migration 151): the rows behind the file routes (transport/http/files.ts, JSON;
 * images/media.ts, the bytes) and the transcript. The upload that brings a file up is the image
 * upload's (images/store.ts), which calls insertFile when the last chunk is in. Every read and write
 * is scoped to the caller: a file or session that is not the caller's answers the same notFound as
 * one that does not exist. No query reads `data` or `text` but readFile and the send path
 * (files/send.ts); a listing names its columns.
 *
 * A finished file waits, with messageId null, for a message to take it (images/send.ts); until then
 * the owner may delete it, and the list (listFiles) leaves it out. A file no message took is
 * swept a day after it finished (images/store.ts sweepAbandoned). A file an agent shared (source
 * `agent`, migration 152, files/share.ts) is never taken by a message, deleted or swept; it is
 * listed with messageId null, and the transcript shows it under the call that shared it.
 */

const UUID = UUID_PATTERN;

const FILE_COLUMN_NAMES = [
  'id',
  'sessionId',
  'name',
  'kind',
  'mime',
  'bytes',
  'pages',
  'codec',
  'source',
  'path',
  'messageId',
  'forwardedFromFileId',
  'forwardedBySessionId',
  'forwardedByAgentName',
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
  codec: string | null;
  source: SessionFile['source'];
  path: string | null;
  messageId: string | null;
  forwardedFromFileId: string | null;
  forwardedBySessionId: string | null;
  forwardedByAgentName: string | null;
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
  codec: row.codec,
  source: row.source,
  path: row.path,
  messageId: row.messageId,
  forwardedFromFileId: row.forwardedFromFileId,
  forwardedBySessionId: row.forwardedBySessionId,
  forwardedByAgentName: row.forwardedByAgentName,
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

// Stores inspected bytes as a file of the session and owner: the owner's upload, unsent, or with
// `path` a file an agent shared (storeAgentFile), which waits for no message.
const insertFile = async (
  file: { sessionId: string; userId: number; name: string; path?: string },
  inspected: InspectedFile,
  data: Buffer,
  transaction?: Transaction,
): Promise<SessionFile> => {
  const [row] = await sequelize.query<FileRow>(
    `INSERT INTO "sessionFiles"
       ("id", "sessionId", "userId", "source", "path", "name", "kind", "mime", "bytes", "pages",
        "text", "codec", "data")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     RETURNING ${FILE_COLUMNS}`,
    {
      bind: [
        crypto.randomUUID(),
        file.sessionId,
        file.userId,
        file.path === undefined ? 'user' : 'agent',
        file.path ?? null,
        file.name,
        inspected.kind,
        inspected.mime,
        data.length,
        inspected.pages,
        inspected.text,
        inspected.codec,
        data,
      ],
      type: QueryTypes.SELECT,
      ...(transaction === undefined ? {} : { transaction }),
    },
  );
  if (row === undefined) throw new Error('The stored file was not returned');
  return toFile(row);
};

// Stores an upload's inspected bytes as a file of the upload's session and owner, unsent.
export const insertUploadedFile = async (
  upload: { sessionId: string; userId: number; name: string },
  inspected: InspectedFile,
  data: Buffer,
  transaction: Transaction,
): Promise<SessionFile> => insertFile(upload, inspected, data, transaction);

// Stores a file an agent shared (share.ts), already inspected, in its session as the session
// owner's; `path` is where the agent saved it. It is in no message and stays unsent for good.
export const storeAgentFile = async (
  file: { sessionId: string; userId: number; name: string; path: string },
  inspected: InspectedFile,
  data: Buffer,
): Promise<SessionFile> => insertFile(file, inspected, data);

// Every file of the caller's session and its hand-off chain that a message carried or an agent shared:
// oldest first, a message's files together (by its earliest file) in the order attached (`position`),
// so a client filling a message's files from this list shows them as the transcript does; an agent's
// file (no message) by its own time. An upload not sent yet is the composer's, not this list's.
export const listFiles = async (userId: number, sessionId: string): Promise<Array<SessionFile>> => {
  const session = await ownedSession(userId, sessionId);
  const rows = await sequelize.query<FileRow>(
    `SELECT ${FILE_COLUMNS} FROM "sessionFiles"
     WHERE "sessionId" = ANY($1::uuid[]) AND ("source" = 'agent' OR "messageId" IS NOT NULL)
     ORDER BY CASE WHEN "messageId" IS NULL THEN "createdAt"
                   ELSE MIN("createdAt") OVER (PARTITION BY "messageId") END,
              "messageId", "position", "id"`,
    { bind: [await sessionsInHandOffChain(userId, session.id)], type: QueryTypes.SELECT },
  );
  return rows.map(toFile);
};

// Removes the caller's own upload while no message has taken it; a file an agent shared or was
// passed is never deleted this way.
export const deleteFile = async (userId: number, fileId: string): Promise<void> => {
  if (!UUID.test(fileId)) throw noFile();
  const [row] = await sequelize.query<{ id: string }>(
    `SELECT "id" FROM "sessionFiles" WHERE "id" = $1 AND "userId" = $2`,
    { bind: [fileId, userId], type: QueryTypes.SELECT },
  );
  if (row === undefined) throw noFile();
  const deleted = await sequelize.query<{ id: string }>(
    `DELETE FROM "sessionFiles"
     WHERE "id" = $1 AND "userId" = $2 AND "source" = 'user' AND "messageId" IS NULL
     RETURNING "id"`,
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
  bytes: number;
}

export const readFileInfo = async (
  userId: number,
  fileId: string,
): Promise<FileDownload | null> => {
  if (!UUID.test(fileId)) return null;
  const [row] = await sequelize.query<FileDownload>(
    `SELECT "name", "kind", "mime", "bytes" FROM "sessionFiles" WHERE "id" = $1 AND "userId" = $2`,
    { bind: [fileId, userId], type: QueryTypes.SELECT },
  );
  return row ?? null;
};

export const readFileBytes = async (
  fileId: string,
  offset: number,
  length: number,
): Promise<Buffer> => {
  const [row] = await sequelize.query<{ chunk: Buffer }>(
    `SELECT substring("data" FROM $2::int FOR $3::int) AS "chunk" FROM "sessionFiles" WHERE "id" = $1`,
    { bind: [fileId, offset + 1, length], type: QueryTypes.SELECT },
  );
  return row?.chunk ?? Buffer.alloc(0);
};
