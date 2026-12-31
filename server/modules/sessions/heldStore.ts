import type { UUID } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import type { ImageMime } from '../../../shared/validation/SessionImage';
import type {
  ImageMessage,
  Message,
  PromptFile,
  PromptImage,
  TurnPrompt,
} from '../claude/turnInput';
import type { FileKind } from '../../../shared/validation/SessionFile';
import type { Held } from './holdState';
import { keyedQueue } from './keyedQueue';

/*
 * The messages held for a paused session, kept in the database (heldMessages, migration 132) so a
 * hub restart keeps them: a row is written when a message is held and deleted when it is handed
 * over or dropped (turns.ts), and heldRestore.ts reads them back at start. This file is the only
 * one that touches the table, and turns.ts only tells it what happened.
 *
 * The writes cannot be awaited where the hold changes: turns.ts holds and releases synchronously,
 * so that two messages for one session never start two turns. Each session's writes instead go
 * through one line, in the order they were asked, so a later insert never passes an earlier delete
 * and the table follows the memory. flushed() is what a caller waits on to know its message is
 * stored (dispatch.ts waits only when the session has writes pending), flushAll() what the hub's
 * shutdown waits on. A write that fails is tried once more, then logged naming the session, and
 * makes a flushed() of that session that was waiting for it reject, so a sender is told its message
 * is held in memory only.
 *
 * A message is stored as turns.ts holds it: the blocks of its final text, with the rules block, the
 * library note and the hub's wrapper already in it, so nothing is worked out again. An image's bytes
 * stay in sessionImages, where its send claimed them; the row keeps the image's id and the message
 * ids it is linked under, and the bytes are read back with the message (decode). A file is held the
 * same way, its content staying in sessionFiles.
 *
 * A message is lost only if the process dies between holding it in memory and its insert, a window
 * of milliseconds that no ack can close, since the sender is told the id the moment it is held.
 */

// What the table holds of one message, besides its session and owner.
interface StoredBlock {
  text: string;
  images: Array<{ imageId: string; links: Array<string> }>;
  // absent in rows stored before files existed (migration 151)
  files?: Array<{ fileId: string; links: Array<string> }>;
}

type StoredPart = string | StoredBlock;

// One row, in the order its session holds them (position ascending).
interface HeldRow {
  sessionId: string;
  userId: string | number;
  id: UUID;
  position: string | number;
  shape: 'text' | 'prompt';
  blocks: Array<StoredPart>;
  carried: Array<string>;
  fromSessionId: string | null;
  startsFirstTurn: boolean;
}

const encodeMessage = (message: Message): StoredPart =>
  typeof message === 'string'
    ? message
    : {
        text: message.text,
        images: message.images.map(({ imageId, links }) => ({ imageId, links })),
        files: (message.files ?? []).map(({ fileId, links }) => ({ fileId, links })),
      };

const blocksOf = (entry: Held): Array<Message> => {
  if ('text' in entry) return [entry.text];
  return typeof entry.prompt === 'string' ? [entry.prompt] : entry.prompt;
};

const lines = keyedQueue<string>();
const pending = new Map<string, number>();
const failures = new Map<string, Array<unknown>>();

/*
 * Runs `write` after the session's earlier writes. The line itself never rejects, since a failed
 * write must not stop the writes behind it; the failure is kept for flushed() instead.
 */
const enqueue = (sessionId: string, what: string, write: () => Promise<void>): void => {
  pending.set(sessionId, (pending.get(sessionId) ?? 0) + 1);
  const attempt = async (): Promise<void> => {
    try {
      await write();
    } catch {
      await write();
    }
  };
  lines
    .run(sessionId, async () => {
      try {
        await attempt();
      } catch (error: unknown) {
        console.error(`Writing ${what} of session ${sessionId} failed twice`, error);
        failures.set(sessionId, [...(failures.get(sessionId) ?? []), error]);
      } finally {
        const left = (pending.get(sessionId) ?? 1) - 1;
        if (left === 0) pending.delete(sessionId);
        else pending.set(sessionId, left);
      }
    })
    .catch((error: unknown) => {
      console.error(`Tracking the write of ${what} of session ${sessionId} failed`, error);
    });
};

/*
 * Stores a message just held, behind the session's stored ones, or ahead of them when `ahead`. The
 * position is worked out from the rows the table holds (the session's writes run one at a time), not
 * from the memory: rows left behind by a hand-over that failed, or a hold forgotten after a failed
 * start, must not make a later hold collide with them. The insert does nothing when the row is
 * there already, so the retry of an insert that committed (its answer lost) is not a failure.
 * O(blocks) time.
 */
export const persistHeld = (
  { sessionId, userId }: { sessionId: string; userId: number },
  entry: Held,
  ahead: boolean,
): void => {
  enqueue(sessionId, `the held message ${entry.id}`, async () => {
    await sequelize.query(
      `INSERT INTO "heldMessages"
         ("sessionId", "id", "userId", "position", "shape", "blocks", "carried", "fromSessionId",
          "startsFirstTurn")
       SELECT $1::uuid, $2::uuid, $3::bigint,
              CASE WHEN $4::boolean THEN COALESCE(MIN("position"), 1) - 1
                   ELSE COALESCE(MAX("position"), 0) + 1 END,
              $5, $6::jsonb, $7::jsonb, $8::uuid, $9::boolean
       FROM "heldMessages" WHERE "sessionId" = $1::uuid
       ON CONFLICT ("sessionId", "id") DO NOTHING`,
      {
        bind: [
          sessionId,
          entry.id,
          userId,
          ahead,
          'text' in entry ? 'text' : 'prompt',
          JSON.stringify(blocksOf(entry).map(encodeMessage)),
          JSON.stringify('carried' in entry ? entry.carried : []),
          entry.from,
          entry.startsFirstTurn,
        ],
      },
    );
  });
};

// Deletes the stored messages with these ids, for ones handed over or dropped.
export const forgetHeld = (sessionId: string, ids: ReadonlyArray<string>): void => {
  if (ids.length === 0) return;
  enqueue(sessionId, `the release of ${ids.length} held message(s)`, async () => {
    await sequelize.query(
      `DELETE FROM "heldMessages" WHERE "sessionId" = $1 AND "id" = ANY($2::uuid[])`,
      { bind: [sessionId, ids] },
    );
  });
};

// Deletes every stored message of the session (a kill drops what it held).
export const forgetAllHeld = (sessionId: string): void => {
  enqueue(sessionId, 'the drop of its held messages', async () => {
    await sequelize.query(`DELETE FROM "heldMessages" WHERE "sessionId" = $1`, {
      bind: [sessionId],
    });
  });
};

/*
 * Resolves when every write asked for the session so far is done; null when none is pending, so a
 * caller with nothing to wait for pays nothing. Rejects with what a write that failed during the wait
 * threw.
 */
export const flushed = (sessionId: string): Promise<void> | null => {
  if (!pending.has(sessionId)) {
    failures.delete(sessionId);
    return null;
  }
  const line = lines.lastOf(sessionId);
  // a write that failed before this call is not the caller's (it was logged when it failed); only
  // the ones that fail while the caller waits are, so it is never told of an earlier, unrelated one
  const alreadyFailed = failures.get(sessionId)?.length ?? 0;
  return line.then(() => {
    const failed = failures.get(sessionId)?.slice(alreadyFailed) ?? [];
    if (!pending.has(sessionId)) failures.delete(sessionId);
    if (failed.length > 0) {
      throw new Error(
        `A message held for session ${sessionId} could not be stored; it is held in memory only and a restart would lose it`,
        { cause: failed[0] },
      );
    }
  });
};

/*
 * Waits for every pending write, at most `limitMs`; the ids of the sessions still writing then (none
 * when all finished). The shutdown's wait (main.ts).
 */
export const flushAll = async (limitMs: number): Promise<Array<string>> => {
  const timedOut = Symbol('timedOut');
  const outcome = await Promise.race([
    Promise.all(lines.all()).then(() => null),
    new Promise<typeof timedOut>((resolve) => {
      setTimeout(() => {
        resolve(timedOut);
      }, limitMs).unref();
    }),
  ]);
  return outcome === timedOut ? [...pending.keys()] : [];
};

/*
 * Waits for the pending writes when the hub is told to stop (SIGINT, SIGTERM), so a restart keeps
 * what was held a moment before it, at most SHUTDOWN_FLUSH_MS; the sessions still writing then are
 * logged. Like the editors' handler (editor/editors.ts): once done it hands the signal back when no
 * other handler is left, so the hub still exits.
 */
const SHUTDOWN_FLUSH_MS = 5000;

export const flushHeldOnSignals = (): void => {
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    const handler = (): void => {
      flushAll(SHUTDOWN_FLUSH_MS)
        .then((unwritten) => {
          if (unwritten.length > 0) {
            console.error(
              `Held messages of ${unwritten.length} session(s) were not stored in time: ${unwritten.join(', ')}`,
            );
          }
        })
        .catch((error: unknown) => {
          console.error('Storing the held messages at shutdown failed', error);
        })
        .finally(() => {
          process.off(signal, handler);
          if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
        });
    };
    process.on(signal, handler);
  }
};

// What a stored block's attachments read back as, by id: an image's type and base64 bytes, a file's
// name, kind and content as the prompt carries it (a PDF's base64, any other kind's text).
interface Attachments {
  images: Map<string, { mime: ImageMime; data: string }>;
  files: Map<string, { name: string; kind: FileKind; data: string }>;
}

// Reads the images and files the stored blocks name, for one session's rows.
const attachmentsOf = async (sessionId: string, rows: Array<HeldRow>): Promise<Attachments> => {
  const blocks = rows.flatMap((row) =>
    row.blocks.flatMap((block) => (typeof block === 'string' ? [] : [block])),
  );
  const imageIds = blocks.flatMap((block) => block.images.map(({ imageId }) => imageId));
  const fileIds = blocks.flatMap((block) => (block.files ?? []).map(({ fileId }) => fileId));
  const found: Attachments = { images: new Map(), files: new Map() };
  if (imageIds.length > 0) {
    const images = await sequelize.query<{ id: string; mime: ImageMime; data: Buffer }>(
      `SELECT "id", "mime", "data" FROM "sessionImages"
       WHERE "sessionId" = $1 AND "id" = ANY($2::uuid[])`,
      { bind: [sessionId, imageIds], type: QueryTypes.SELECT },
    );
    for (const row of images) {
      found.images.set(row.id, { mime: row.mime, data: Buffer.from(row.data).toString('base64') });
    }
  }
  if (fileIds.length > 0) {
    const files = await sequelize.query<{
      id: string;
      name: string;
      kind: FileKind;
      data: Buffer;
      text: string | null;
    }>(
      `SELECT "id", "name", "kind", "data", "text" FROM "sessionFiles"
       WHERE "sessionId" = $1 AND "id" = ANY($2::uuid[])`,
      { bind: [sessionId, fileIds], type: QueryTypes.SELECT },
    );
    for (const row of files) {
      found.files.set(row.id, {
        name: row.name,
        kind: row.kind,
        data: row.kind === 'pdf' ? Buffer.from(row.data).toString('base64') : (row.text ?? ''),
      });
    }
  }
  return found;
};

const decodeBlock = (block: StoredPart, sessionId: string, attachments: Attachments): Message => {
  if (typeof block === 'string') return block;
  const carried: Array<PromptImage> = [];
  for (const { imageId, links } of block.images) {
    const bytes = attachments.images.get(imageId);
    if (bytes === undefined) {
      // the message still goes; naming the image is all a reader of the log needs
      console.error(`Image ${imageId} of a held message of session ${sessionId} is gone; dropped`);
    } else {
      carried.push({ imageId, links, ...bytes });
    }
  }
  const carriedFiles: Array<PromptFile> = [];
  for (const { fileId, links } of block.files ?? []) {
    const content = attachments.files.get(fileId);
    if (content === undefined) {
      console.error(`File ${fileId} of a held message of session ${sessionId} is gone; dropped`);
    } else {
      carriedFiles.push({ fileId, links, ...content });
    }
  }
  const message: ImageMessage = {
    text: block.text,
    images: carried,
    ...(carriedFiles.length === 0 ? {} : { files: carriedFiles }),
  };
  return message;
};

const decodePrompt = (blocks: Array<Message>): TurnPrompt => {
  const [only] = blocks;
  return blocks.length === 1 && typeof only === 'string' ? only : blocks;
};

// A session's stored messages, oldest position first, and the user they belong to.
export interface StoredSession {
  sessionId: string;
  userId: number;
  entries: Array<Held>;
}

/*
 * Every stored message, grouped by session, the sessions in the order each was first held (so Resume
 * all hands over in that order, turns.ts) and each session's messages in the order they were held. Read once at
 * start (heldRestore.ts). O(rows) time and memory, plus one query per session holding images or files.
 */
export const loadStoredHeld = async (): Promise<Array<StoredSession>> => {
  const rows = await sequelize.query<HeldRow>(
    `SELECT "sessionId", "userId", "id", "position", "shape", "blocks", "carried",
            "fromSessionId", "startsFirstTurn"
     FROM "heldMessages"
     ORDER BY MIN("createdAt") OVER (PARTITION BY "sessionId"), "sessionId", "position"`,
    { type: QueryTypes.SELECT },
  );
  const bySession = new Map<string, Array<HeldRow>>();
  for (const row of rows) {
    bySession.set(row.sessionId, [...(bySession.get(row.sessionId) ?? []), row]);
  }
  const loaded: Array<StoredSession> = [];
  for (const [sessionId, own] of bySession) {
    const attachments = await attachmentsOf(sessionId, own);
    const [first] = own;
    if (first === undefined) continue;
    loaded.push({
      sessionId,
      userId: Number(first.userId),
      entries: own.map((row) => {
        const blocks = row.blocks.map((block) => decodeBlock(block, sessionId, attachments));
        const base = { from: row.fromSessionId, startsFirstTurn: row.startsFirstTurn };
        const [text] = blocks;
        const entry: Held =
          row.shape === 'text' && text !== undefined
            ? { ...base, id: row.id, text }
            : { ...base, id: row.id, prompt: decodePrompt(blocks), carried: row.carried };
        return entry;
      }),
    });
  }
  return loaded;
};

// Deletes every stored message of a session with no hold to restore (a retired one).
export const deleteStoredHeld = async (sessionIds: ReadonlyArray<string>): Promise<void> => {
  if (sessionIds.length === 0) return;
  await sequelize.query(`DELETE FROM "heldMessages" WHERE "sessionId" = ANY($1::uuid[])`, {
    bind: [sessionIds],
  });
};
