import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { IMAGES_PER_MESSAGE } from '../../../shared/validation/SessionImage';
import type { ImageMime, SessionImage } from '../../../shared/validation/SessionImage';
import { imagesOf } from '../claude/turnInput';
import type { PromptImage, TurnPrompt } from '../claude/turnInput';
import { ImageError } from './errors';
import { imageColumns, toImage } from './store';
import type { ImageRow } from './store';

/*
 * How a user's images go with a message (sessions/dispatch.ts, ws/sessions.ts `send`), and a
 * forwarded image with the hub message that carries it (images/forward.ts makes it unsent, the same
 * way an upload waits, and dispatch claims it for that message).
 *
 * claimImages takes them for the message as it is accepted: each must be a finished upload of this
 * session and this user, not yet taken by another message, or the whole send is refused and none is
 * taken. Taking one sets its messageId (to the claim's own id, until it is linked) and its position
 * in the message, in one statement, so two sends naming one image can never both have it, and the
 * owner can no longer delete it (store.ts deleteImage). The images come back with their bytes as
 * base64, which is what the message carries from then on, through a pause, an interrupt or a
 * re-delivery alike (claude/turnInput.ts). A send that fails before its message is handed over
 * gives them back (releaseClaim).
 *
 * linkImages then ties the images to the message the transcript will find them under, twice over.
 * First when the message is accepted, to the id its sender is told (the `sent` reply's), so a
 * client pairs its images with its message at once. Then whenever the message is pushed into a
 * turn (claude/execute.ts), to the uuid it was stamped with, which is the uuid the CLI stores it
 * under (a user entry's own, or a queued command's source_uuid: claude/sessionStore.ts), with the
 * position of each image among every image that pushed prompt carries. The two are one uuid for a
 * message that goes into a running turn, starts one, or is held and then sent into its turn; they
 * differ for a message carried into a later turn's first message (an interrupt, a pause that
 * releases into a new turn, a re-delivery after its turn ended), whose images are then renumbered
 * among all the carried ones.
 *
 * A link is one statement that writes messageId and position for the whole list, and it applies
 * only to rows still under an id this image has been linked or claimed under (PromptImage.links),
 * so a link can never go back to an older one. Links run one at a time per session, in the order
 * they were asked for (the push and the accept are synchronous, so they cannot await): a later link
 * always runs after an earlier one. A link that fails is tried again (LINK_RETRIES_MS), and one that
 * still fails, or finds a row under an id it does not expect, is logged as an error naming the
 * images, which a reload then shows without their message. Each image whose messageId or position
 * changed is reported (`added`, an imageAdded event).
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
         AND "source" IN ('user', 'forward') AND "messageId" IS NULL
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
        : [
            {
              imageId,
              mime: row.mime,
              data: Buffer.from(row.data).toString('base64'),
              links: [id],
            },
          ];
    }),
  };
};

// The images a failed send gave back, by the error it failed with: the refusal frame names them
// (transport/ws/sessions.ts), so the client puts back only images that are free to send again.
const freedBy = new WeakMap<object, ReadonlyArray<string>>();

export const freedImagesOf = (error: unknown): ReadonlyArray<string> | undefined =>
  typeof error === 'object' && error !== null ? freedBy.get(error) : undefined;

// Gives back the images a claim took, for a send that failed before its message was handed over.
export const releaseClaim = async (sessionId: string, claimId: string): Promise<void> => {
  await sequelize.query(
    `UPDATE "sessionImages" SET "messageId" = NULL, "position" = NULL
     WHERE "sessionId" = $1 AND "messageId" = $2`,
    { bind: [sessionId, claimId] },
  );
};

export const LINK_RETRIES_MS = [50, 250, 1000];

// Each session's last link, which the next one waits for; it never rejects.
const linking = new Map<string, Promise<void>>();

type LinkedRow = ImageRow & { position: number; wasMessage: string; wasPosition: number | null };

const writeLink = async (
  sessionId: string,
  messageId: string,
  imageIds: Array<string>,
  accepted: Array<string>,
): Promise<Array<LinkedRow>> =>
  sequelize.query<LinkedRow>(
    `UPDATE "sessionImages" AS "i"
     SET "messageId" = $1, "position" = array_position($3::uuid[], "i"."id") - 1
     FROM (
       SELECT "id", "messageId", "position" FROM "sessionImages"
       WHERE "id" = ANY($3::uuid[]) AND "sessionId" = $2 AND "messageId" = ANY($4::uuid[])
       FOR UPDATE
     ) AS "was"
     WHERE "i"."id" = "was"."id"
     RETURNING ${imageColumns('i')},
       "i"."position", "was"."messageId" AS "wasMessage", "was"."position" AS "wasPosition"`,
    { bind: [messageId, sessionId, imageIds, accepted], type: QueryTypes.SELECT },
  );

interface Link {
  sessionId: string;
  messageId: string;
  imageIds: Array<string>;
  // the ids the rows may still be under: every id these images were claimed or linked under
  accepted: Array<string>;
}

const linkOnce = async (
  { sessionId, messageId, imageIds, accepted }: Link,
  added: (image: SessionImage) => void,
): Promise<void> => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const rows = await writeLink(sessionId, messageId, imageIds, accepted);
      if (rows.length !== imageIds.length) {
        const found = new Set(rows.map((row) => row.id));
        console.error(
          `Session ${sessionId}: images ${imageIds.filter((id) => !found.has(id)).join(', ')} were not under an id message ${messageId} expected, so they were not linked to it`,
        );
      }
      rows.sort((a, b) => a.position - b.position);
      for (const row of rows) {
        if (row.wasMessage !== messageId || row.wasPosition !== row.position) added(toImage(row));
      }
      return;
    } catch (error) {
      const wait = LINK_RETRIES_MS[attempt];
      if (wait === undefined) {
        console.error(
          `Session ${sessionId}: linking images ${imageIds.join(', ')} to message ${messageId} failed ${attempt + 1} times; they will show without their message`,
          error,
        );
        return;
      }
      await Bun.sleep(wait);
    }
  }
};

/*
 * Links the images to `messageId`, positioned in this order, after every link the session asked
 * for before (see the header). Returns at once: the link runs in the session's line.
 */
export const linkImages = (
  sessionId: string,
  messageId: string,
  images: ReadonlyArray<PromptImage>,
  added: (image: SessionImage) => void,
): void => {
  if (images.length === 0) return;
  const imageIds = images.map(({ imageId }) => imageId);
  for (const image of images) if (!image.links.includes(messageId)) image.links.push(messageId);
  const accepted = [...new Set(images.flatMap(({ links }) => links))];
  const before = linking.get(sessionId) ?? Promise.resolve();
  const run = before.then(async () =>
    linkOnce({ sessionId, messageId, imageIds, accepted }, added),
  );
  linking.set(sessionId, run);
  // linkOnce never rejects; the line is forgotten once its last link is done
  run
    .finally(() => {
      if (linking.get(sessionId) === run) linking.delete(sessionId);
    })
    .catch(() => undefined);
};

/*
 * A continued session's hand-over of a message with images (sessions/dispatch.ts): claims them, runs
 * `handOver` with them and a `told` for its onSent, and gives them back when it fails before the
 * message was handed over. `told` links the images to the id the sender is told (see the header).
 */
export const handOverWithImages = async (
  owner: { userId: number; sessionId: string; imageIds: ReadonlyArray<string> },
  added: (image: SessionImage) => void,
  handOver: (images: Array<PromptImage>, told: (id: string) => void) => Promise<void>,
): Promise<void> => {
  const { userId, sessionId, imageIds } = owner;
  const claim = await claimImages(userId, sessionId, imageIds);
  const state = { handed: false };
  try {
    await handOver(claim.images, (id) => {
      state.handed = true;
      linkImages(sessionId, id, claim.images, added);
    });
  } catch (error) {
    if (!state.handed && claim.images.length > 0) {
      await releaseClaim(sessionId, claim.id);
      if (typeof error === 'object' && error !== null) {
        freedBy.set(
          error,
          claim.images.map(({ imageId }) => imageId),
        );
      }
    }
    throw error;
  }
};

// For claude/execute.ts: links the images a pushed prompt carries to the uuid it was pushed under,
// and answers that uuid.
export const pushStamper =
  (sessionId: string, added: (image: SessionImage) => void) =>
  (id: string, pushed: TurnPrompt): string => {
    linkImages(sessionId, id, imagesOf(pushed), added);
    return id;
  };
