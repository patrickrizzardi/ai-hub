import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import {
  ATTACHABLE_FILE_KINDS,
  ATTACHMENTS_PER_MESSAGE,
} from '../../../shared/validation/SessionFile';
import { LibraryError } from '../library/errors';
import { handOffChainOf } from './handOffChain';
import { isUuid } from './store';

/*
 * Passing attachments on: the images and files a message of the sender's own session carried, copied
 * into another session of the same user as attachments of their own, waiting unsent until a message
 * of that session takes them (send.ts claimAttachments, handOverWithAttachments). It is the one copy
 * every route that hands attachments to another agent uses: dispatch_agent's attachmentIds
 * (sessions/dispatch.ts) and forward_file (sessions/hubForward.ts).
 *
 * The bytes are copied, not shared, by one INSERT ... SELECT per table inside the database, so they
 * never pass through the hub's memory and the receiver keeps them when the sender's session goes
 * (the copy's `forwardedFromImageId` goes null then, images/forward.ts). O(attachments) statements
 * and O(total bytes) database space: at most ATTACHMENTS_PER_MESSAGE copies of at most 20 MB each.
 *
 * What may be passed is decided in the copying statement itself, so no check can go stale: the
 * original must be in the sender's own session or one it was handed off from (images/handOffChain.ts,
 * so the owner's uploads survive a hand-off) and the sender's user's, and a message carried it
 * (its messageId is set: the owner's upload that was sent, a file or image passed down or forwarded
 * to the sender, which a message carried), or it is an image or file the sender shared (source
 * `agent`). An upload still waiting in the owner's composer is never passed. Images and files copy
 * as source `forward` with the sender's session id and agent name, so the receiver's chat shows who
 * passed it.
 *
 * All or nothing: when any id does not match, the transaction rolls back and nothing is copied. One
 * sentence refuses every cause (an id of another session, another user's, a waiting upload, one
 * that does not exist), so it tells the sender nothing about ids it does not already hold.
 */

// The ids of attachments waiting in a session for a message to take them.
export interface AttachmentIds {
  imageIds: Array<string>;
  fileIds: Array<string>;
}

export const NO_ATTACHMENTS: AttachmentIds = { imageIds: [], fileIds: [] };

export const hasAttachments = ({ imageIds, fileIds }: AttachmentIds): boolean =>
  imageIds.length + fileIds.length > 0;

const NOT_PASSABLE =
  'is not an image or file in your own session that a message carried, or one you shared. Pass an attachment by the id shown in the message that brought it, or by the id share_image or share_file answered. A video or archive you shared cannot be passed on: no agent can read it.';

// What a dispatch passes on: the sender's attachment ids, and the name its agent goes by on each
// copied image's forward tag.
export interface PassedAttachments {
  ids: Array<string>;
  senderAgentName: string;
}

const refuse = (message: string): LibraryError => new LibraryError(message, 'notFound');

// A source id and the id its copy gets.
interface Pair {
  from: string;
  to: string;
}

interface Copy {
  userId: number;
  fromSessionId: string;
  toSessionId: string;
  // the sending agent's name, kept with each copied image as its forward tag
  senderAgentName: string;
  // the original ids, in the order the copies are to ride in a message
  ids: ReadonlyArray<string>;
  // which kinds may be passed: a tool that takes only files refuses an image id
  kinds: 'images' | 'files' | 'both';
  transaction?: Transaction;
}

const idsOf = async (
  sql: string,
  bind: Array<unknown>,
  transaction: Transaction,
): Promise<Array<string>> => {
  const rows = await sequelize.query<{ id: string }>(sql, {
    bind,
    type: QueryTypes.SELECT,
    transaction,
  });
  return rows.map(({ id }) => id);
};

// Both statements read the originals through `pair`; a file or image id matches only its own table.
const copyIn = async (
  copy: Copy,
  pairs: ReadonlyArray<Pair>,
  chain: Array<string>,
  transaction: Transaction,
): Promise<{ imageIds: Array<string>; fileIds: Array<string> }> => {
  const sources = pairs.map(({ from }) => from);
  const targets = pairs.map(({ to }) => to);
  const { userId, toSessionId, senderAgentName, kinds } = copy;
  const imageIds =
    kinds === 'files'
      ? []
      : await idsOf(
          `INSERT INTO "sessionImages"
             ("id", "sessionId", "userId", "source", "name", "mime", "bytes", "width", "height",
              "path", "data", "forwardedFromImageId", "forwardedBySessionId", "forwardedByAgentName")
           SELECT "pair"."target", $1, "original"."userId", 'forward', "original"."name",
                  "original"."mime", "original"."bytes", "original"."width", "original"."height",
                  NULL, "original"."data", "original"."id", "original"."sessionId"::text, $2
           FROM unnest($3::uuid[], $4::uuid[]) AS "pair"("source", "target")
           JOIN "sessionImages" AS "original" ON "original"."id" = "pair"."source"
           WHERE "original"."sessionId" = ANY($5::uuid[]) AND "original"."userId" = $6
             AND ("original"."messageId" IS NOT NULL OR "original"."source" = 'agent')
           RETURNING "id"`,
          [toSessionId, senderAgentName, sources, targets, chain, userId],
          transaction,
        );
  const fileIds =
    kinds === 'images'
      ? []
      : await idsOf(
          `INSERT INTO "sessionFiles"
             ("id", "sessionId", "userId", "source", "name", "kind", "mime", "bytes", "pages", "text",
              "data", "path", "forwardedFromFileId", "forwardedBySessionId", "forwardedByAgentName")
           SELECT "pair"."target", $1, "original"."userId", 'forward', "original"."name",
                  "original"."kind", "original"."mime", "original"."bytes", "original"."pages",
                  "original"."text", "original"."data", NULL, "original"."id",
                  "original"."sessionId"::text, $6
           FROM unnest($2::uuid[], $3::uuid[]) AS "pair"("source", "target")
           JOIN "sessionFiles" AS "original" ON "original"."id" = "pair"."source"
           WHERE "original"."sessionId" = ANY($4::uuid[]) AND "original"."userId" = $5
             AND "original"."kind"::text = ANY($7::text[])
             AND ("original"."messageId" IS NOT NULL OR "original"."source" = 'agent')
           RETURNING "id"`,
          [
            toSessionId,
            sources,
            targets,
            chain,
            userId,
            senderAgentName,
            [...ATTACHABLE_FILE_KINDS],
          ],
          transaction,
        );
  return { imageIds, fileIds };
};

/*
 * Copies the sender's attachments `ids` into `toSessionId`, unsent, and answers the copies' ids by
 * kind, each list in the order of `ids`. Throws a LibraryError (notFound) naming the ids given that
 * cannot be passed, or one when more than ATTACHMENTS_PER_MESSAGE are given, and copies nothing then.
 * With `transaction` the copies are part of the caller's transaction, so a later refusal in it takes
 * them back; without, they are made in one of their own.
 */
export const copyAttachments = async (copy: Copy): Promise<AttachmentIds> => {
  const unique = [...new Set(copy.ids)];
  if (unique.length > ATTACHMENTS_PER_MESSAGE) {
    throw refuse(`A message carries at most ${ATTACHMENTS_PER_MESSAGE} attachments.`);
  }
  const malformed = unique.filter((id) => !isUuid(id));
  if (malformed.length > 0) {
    throw refuse(`Attachment id ${JSON.stringify(malformed[0]?.slice(0, 64))} is not a valid id.`);
  }
  if (unique.length === 0) return NO_ATTACHMENTS;
  const pairs = unique.map((from) => ({ from, to: crypto.randomUUID() }));
  const run = async (transaction: Transaction): Promise<AttachmentIds> => {
    const chain = await handOffChainOf(copy.userId, copy.fromSessionId);
    const made = await copyIn(copy, pairs, chain, transaction);
    const copied = new Set([...made.imageIds, ...made.fileIds]);
    const missing = pairs.filter(({ to }) => !copied.has(to));
    if (missing.length > 0) {
      throw refuse(`Attachment ${missing.map(({ from }) => from).join(', ')} ${NOT_PASSABLE}`);
    }
    const imageCopies = new Set(made.imageIds);
    return {
      imageIds: pairs.filter(({ to }) => imageCopies.has(to)).map(({ to }) => to),
      fileIds: pairs.filter(({ to }) => !imageCopies.has(to)).map(({ to }) => to),
    };
  };
  return copy.transaction === undefined ? sequelize.transaction(run) : run(copy.transaction);
};

// Deletes copies no message took, for a hand-over that failed before the message was delivered.
export const discardUnsentCopies = async (
  userId: number,
  sessionId: string,
  { imageIds, fileIds }: AttachmentIds,
): Promise<void> => {
  await sequelize.query(
    `DELETE FROM "sessionImages"
     WHERE "id" = ANY($1::uuid[]) AND "sessionId" = $2 AND "userId" = $3
       AND "source" = 'forward' AND "messageId" IS NULL`,
    { bind: [imageIds, sessionId, userId] },
  );
  await sequelize.query(
    `DELETE FROM "sessionFiles"
     WHERE "id" = ANY($1::uuid[]) AND "sessionId" = $2 AND "userId" = $3 AND "messageId" IS NULL`,
    { bind: [fileIds, sessionId, userId] },
  );
};

/*
 * What a dispatch passes (DispatchInput.passed) into its target session: nothing when it passes
 * none. The sender is the session that sent the message (`fromSessionId`); a dispatch with ids and
 * no sender is a bug of the caller, never a refusal an agent could cause.
 */
export const passedInto = async (input: {
  userId: number;
  fromSessionId: string | undefined;
  passed: PassedAttachments | undefined;
  toSessionId: string;
  transaction?: Transaction;
}): Promise<AttachmentIds> => {
  const { userId, fromSessionId, passed, toSessionId, transaction } = input;
  if (passed === undefined || passed.ids.length === 0) return NO_ATTACHMENTS;
  if (fromSessionId === undefined) {
    throw new Error('A dispatch that passes attachments names the session that sends them');
  }
  return copyAttachments({
    userId,
    fromSessionId,
    toSessionId,
    senderAgentName: passed.senderAgentName,
    ids: passed.ids,
    kinds: 'both',
    ...(transaction === undefined ? {} : { transaction }),
  });
};

// Runs `handOver`, and deletes the copies if it fails before a message took them.
export const discardingOnFailure = async (
  owner: { userId: number; sessionId: string; copies: AttachmentIds },
  handOver: () => Promise<void>,
): Promise<void> => {
  try {
    await handOver();
  } catch (error) {
    const { userId, sessionId, copies } = owner;
    // a hand-over that passed nothing has nothing to delete: no queries on every failed message
    if (!hasAttachments(copies)) throw error;
    await discardUnsentCopies(userId, sessionId, copies).catch((discardError: unknown) => {
      console.error(`Session ${sessionId}: discarding passed attachments failed`, discardError);
    });
    throw error;
  }
};
