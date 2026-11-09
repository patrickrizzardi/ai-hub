import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { IMAGES_PER_MESSAGE } from '../../../shared/validation/SessionImage';
import type { ImageMime, SessionImage } from '../../../shared/validation/SessionImage';
import { imagesOf } from '../claude/turnInput';
import type { PromptImage, TurnPrompt } from '../claude/turnInput';
import { ImageError } from './errors';
import { IMAGE_COLUMNS, toImage } from './store';
import type { ImageRow } from './store';

/*
 * How a user's images go with a message (sessions/dispatch.ts, ws/sessions.ts `send`).
 *
 * claimImages takes them for the message as it is accepted: each must be a finished upload of this
 * session and this user, not yet taken by another message, or the whole send is refused and none is
 * taken. Taking one sets its messageId (to the claim's own id, until stampImages) and its position in the
 * message, in one statement, so two sends naming one image can never both have it, and the owner
 * can no longer delete it (store.ts deleteImage). The images come back with their bytes as base64,
 * which is what the message carries from then on, through a pause, an interrupt or a re-delivery
 * alike (claude/turnInput.ts). A send that fails after the claim gives the images back
 * (releaseClaim).
 *
 * stampImages then sets the images' messageId twice over, each time reporting every image whose
 * messageId changed as an imageAdded event. First when the message is accepted, to the id its sender
 * is told (the `sent` reply's: handOverWithImages), so a client pairs its images with its message
 * at once. Then whenever the message is pushed into a turn (claude/execute.ts pushStamper), to the
 * uuid it was stamped with, which is the uuid the CLI stores it under (a user entry's own, or a
 * queued command's source_uuid: claude/sessionStore.ts), so the transcript finds a message's images
 * by it (sessions/transcript.ts). The two are the same uuid for a message that goes into a running
 * turn, starts one, or is held and then sent into its turn, so the push changes nothing; they
 * differ only for a message carried into a later turn's first message (an interrupt, a pause that
 * releases into a new turn, a re-delivery after its turn ended), which is stored under that turn's
 * opening id, and the push's imageAdded then tells the client the new id.
 */

const CLAIM_REFUSED =
  'One of these images is not an upload of this session waiting to be sent. Remove it and attach it again.';

export interface Claim {
  // the id the images are held under until the message is pushed
  id: string;
  images: Array<PromptImage>;
}

export const claimImages = async (
  userId: number,
  sessionId: string,
  imageIds: ReadonlyArray<string>,
): Promise<Claim> => {
  const id = crypto.randomUUID();
  const ids = [...new Set(imageIds)];
  if (ids.length === 0) return { id, images: [] };
  if (ids.length > IMAGES_PER_MESSAGE) {
    throw new ImageError(`A message carries at most ${IMAGES_PER_MESSAGE} images.`, 'invalid');
  }
  const rows = await sequelize.transaction(async (transaction) => {
    const taken = await sequelize.query<{ id: string; mime: ImageMime; data: Buffer }>(
      `UPDATE "sessionImages"
       SET "messageId" = $1, "position" = array_position($4::uuid[], "id") - 1
       WHERE "id" = ANY($4::uuid[]) AND "sessionId" = $2 AND "userId" = $3
         AND "source" = 'user' AND "messageId" IS NULL
       RETURNING "id", "mime", "data"`,
      { bind: [id, sessionId, userId, ids], type: QueryTypes.SELECT, transaction },
    );
    // a refusal rolls the whole claim back
    if (taken.length !== ids.length) throw new ImageError(CLAIM_REFUSED, 'conflict');
    return taken;
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return {
    id,
    images: ids.flatMap((imageId) => {
      const row = byId.get(imageId);
      return row === undefined
        ? []
        : [{ imageId, mime: row.mime, data: Buffer.from(row.data).toString('base64') }];
    }),
  };
};

// Gives back the images a claim took, for a send that failed after taking them.
export const releaseClaim = async (claimId: string): Promise<void> => {
  await sequelize.query(
    `UPDATE "sessionImages" SET "messageId" = NULL, "position" = NULL WHERE "messageId" = $1`,
    { bind: [claimId] },
  );
};

/*
 * Sets the images' messageId to the uuid their message was pushed under, and their position to
 * their place among every image that message carries (a turn's first message can carry several
 * messages' images), and reports each one that changed, in that order.
 */
export const stampImages = async (
  sessionId: string,
  messageId: string,
  imageIds: ReadonlyArray<string>,
  added: (image: SessionImage) => void,
): Promise<void> => {
  if (imageIds.length === 0) return;
  const rows = await sequelize.query<ImageRow & { position: number | null }>(
    `UPDATE "sessionImages"
     SET "messageId" = $1, "position" = array_position($3::uuid[], "id") - 1
     WHERE "id" = ANY($3::uuid[]) AND "sessionId" = $2 AND "messageId" IS DISTINCT FROM $1
     RETURNING ${IMAGE_COLUMNS}, "position"`,
    { bind: [messageId, sessionId, [...imageIds]], type: QueryTypes.SELECT },
  );
  rows.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  for (const row of rows) added(toImage(row));
};

/*
 * A continued session's hand-over of a message with images (sessions/dispatch.ts): claims them, runs
 * `handOver` with them and a `told` for its onSent, and gives them back when it fails before the
 * message was handed over. `told` stamps the images with the id the sender is told (the `sent`
 * reply's), so their messageId is that id from the moment the message is accepted; the push that
 * stores the message under another uuid (a carry, above) stamps them again.
 */
export const handOverWithImages = async (
  owner: { userId: number; sessionId: string; imageIds: ReadonlyArray<string> },
  added: (image: SessionImage) => void,
  handOver: (images: Array<PromptImage>, told: (id: string) => void) => Promise<void>,
): Promise<void> => {
  const { userId, sessionId, imageIds } = owner;
  const claim = await claimImages(userId, sessionId, imageIds);
  const ids = claim.images.map(({ imageId }) => imageId);
  const state = { handed: false };
  try {
    await handOver(claim.images, (id) => {
      state.handed = true;
      stampLater(sessionId, id, ids, added);
    });
  } catch (error) {
    if (!state.handed && ids.length > 0) await releaseClaim(claim.id);
    throw error;
  }
};

// stampImages, not awaited: the caller is synchronous, and a failed write is logged and leaves the
// images under the id they had.
export const stampLater = (
  sessionId: string,
  messageId: string,
  imageIds: ReadonlyArray<string>,
  added: (image: SessionImage) => void,
): void => {
  if (imageIds.length === 0) return;
  stampImages(sessionId, messageId, imageIds, added).catch((error: unknown) => {
    console.error(`Session ${sessionId}: stamping message ${messageId}'s images failed`, error);
  });
};

// For claude/execute.ts: stamps the images a pushed prompt carries with the uuid it was pushed
// under, and answers that uuid.
export const pushStamper =
  (sessionId: string, added: (image: SessionImage) => void) =>
  (id: string, pushed: TurnPrompt): string => {
    stampLater(
      sessionId,
      id,
      imagesOf(pushed).map(({ imageId }) => imageId),
      added,
    );
    return id;
  };
