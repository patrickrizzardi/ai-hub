import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import type { SessionImage } from '../../../shared/validation/SessionImage';
import { handOffChainOf } from './handOffChain';
import { isUuid, IMAGE_COLUMNS, toImage } from './store';
import type { ImageRow } from './store';

/*
 * The storage half of forward_image (sessions/hubForward.ts): one image of the sender's session
 * copied into the receiving session as an image of its own, source `forward` (migration 118), with
 * the sender's session id and agent name kept as text beside it. The original may be in the sender's
 * session or one it was handed off from (images/handOffChain.ts).
 *
 * The bytes are copied, not shared: the copy is made in the database by one INSERT ... SELECT, so
 * the receiver's chat keeps the image when the sender's session or the original goes, and the bytes
 * never pass through the hub's memory. O(image size) time and database space: one extra copy of
 * at most 10 MB.
 *
 * Which image may be forwarded is decided in that same statement, so no check can go stale before
 * the copy: the original must be in the sender's own session or one it was handed off from, and its user's, and an image of the
 * session's agent (source `agent`: one it shared) or one forwarded to it (source `forward`). The
 * owner's own uploads (source `user`) are never forwarded: the card lets the caller pass on only
 * what it shared or was sent. Anything else, an unknown id and another session's or an owner's
 * upload alike, gives null, which the caller answers the same way for all of them.
 *
 * The copy waits unsent (messageId null) until the hub message that carries it takes it
 * (send.ts claimAttachments): a forward whose message is never handed over is deleted by
 * discardUnsentForward, or after a day by the sweep (store.ts sweepAbandoned).
 */

export const copyImageForForward = async (input: {
  userId: number;
  fromSessionId: string;
  imageId: string;
  toSessionId: string;
  senderAgentName: string;
}): Promise<SessionImage | null> => {
  if (!isUuid(input.imageId)) return null;
  const chain = await handOffChainOf(input.userId, input.fromSessionId);
  const [row] = await sequelize.query<ImageRow>(
    `INSERT INTO "sessionImages"
       ("id", "sessionId", "userId", "source", "name", "mime", "bytes", "width", "height", "path",
        "data", "forwardedFromImageId", "forwardedBySessionId", "forwardedByAgentName")
     SELECT $1, $2, "userId", 'forward', "name", "mime", "bytes", "width", "height", NULL,
            "data", "id", "sessionId"::text, $3
     FROM "sessionImages"
     WHERE "id" = $4 AND "sessionId" = ANY($5::uuid[]) AND "userId" = $6
       AND "source" IN ('agent', 'forward')
     RETURNING ${IMAGE_COLUMNS}`,
    {
      bind: [
        crypto.randomUUID(),
        input.toSessionId,
        input.senderAgentName,
        input.imageId,
        chain,
        input.userId,
      ],
      type: QueryTypes.SELECT,
    },
  );
  return row === undefined ? null : toImage(row);
};

// Deletes a forward no message took, for a send that failed before its message was handed over.
export const discardUnsentForward = async (userId: number, imageId: string): Promise<void> => {
  await sequelize.query(
    `DELETE FROM "sessionImages"
     WHERE "id" = $1 AND "userId" = $2 AND "source" = 'forward' AND "messageId" IS NULL`,
    { bind: [imageId, userId] },
  );
};
