import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { ATTACHMENTS_PER_MESSAGE } from '../../../shared/validation/SessionFile';
import type { FileKind, SessionFile } from '../../../shared/validation/SessionFile';
import { IMAGES_PER_MESSAGE } from '../../../shared/validation/SessionImage';
import type { ImageMime, SessionImage } from '../../../shared/validation/SessionImage';
import type { SessionEvent } from '../../../shared/validation/SessionEvent';
import { filesOf, imagesOf } from '../claude/turnInput';
import type { PromptFile, PromptImage, TurnPrompt } from '../claude/turnInput';
import { fileColumns, toFile } from '../files/store';
import type { FileRow } from '../files/store';
import { ImageError } from './errors';
import { imageColumns, toImage } from './store';
import type { ImageRow } from './store';

/*
 * How a user's images and files go with a message (sessions/dispatch.ts, ws/sessions.ts `send`),
 * and a forwarded image with the hub message that carries it (images/forward.ts makes it
 * unsent, the same way an upload waits, and dispatch claims it for that message).
 *
 * Files (migration 151, files/) go the same way images do, through the same claim and link, which
 * run over the two tables named in ATTACHMENT_TABLES and nothing else: one claim takes a message's
 * images and files together or neither, under one id, and one link line per session orders their
 * links. What differs is only what a row carries: an image's bytes as base64 for the image block, a
 * PDF's bytes as base64 for the document block, any other file's text. Each kind keeps its own
 * positions, from 0, among the message's images or files. Everything below says "image" where the
 * same holds for a file.
 *
 * claimAttachments takes them for the message as it is accepted: each must be a finished upload of this
 * session and this user, not yet taken by another message, or the whole send is refused and none is
 * taken. Taking one sets its messageId (to the claim's own id, until it is linked) and its position
 * in the message, in one statement, so two sends naming one image can never both have it, and the
 * owner can no longer delete it (store.ts deleteImage). The images come back with their bytes as
 * base64, which is what the message carries from then on, through a pause, an interrupt or a
 * re-delivery alike (claude/turnInput.ts). A send that fails before its message is handed over
 * gives them back (releaseClaim).
 *
 * linkAttachments then ties the images to the message the transcript will find them under, twice over.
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
  'One of these attachments is not an upload of this session waiting to be sent. Remove it and attach it again.';

// The listeners of the two kinds of attachment a link can report.
export interface Added {
  image: (image: SessionImage) => void;
  file: (file: SessionFile) => void;
}

// The listeners that report an attachment on a session's channel (imageAdded, fileAdded).
export const attachmentEvents = (
  emit: (event: SessionEvent) => void,
  sessionId: string,
): Added => ({
  image: (image) => {
    emit({ type: 'imageAdded', sessionId, image });
  },
  file: (file) => {
    emit({ type: 'fileAdded', sessionId, file });
  },
});

export interface Claim {
  // the id the attachments are held under until the message is pushed
  id: string;
  images: Array<PromptImage>;
  files: Array<PromptFile>;
}

// A claimed file as the prompt carries it: a PDF's bytes as base64, any other kind's text.
const promptFileOf = (
  row: { id: string; name: string; kind: FileKind; data: Buffer; text: string | null },
  claimId: string,
): PromptFile => ({
  fileId: row.id,
  name: row.name,
  kind: row.kind,
  data: row.kind === 'pdf' ? Buffer.from(row.data).toString('base64') : (row.text ?? ''),
  links: [claimId],
});

export const claimAttachments = async (
  userId: number,
  sessionId: string,
  imageIds: ReadonlyArray<string>,
  fileIds: ReadonlyArray<string>,
): Promise<Claim> => {
  const id = crypto.randomUUID();
  const images = [...new Set(imageIds)];
  const files = [...new Set(fileIds)];
  if (images.length === 0 && files.length === 0) return { id, images: [], files: [] };
  if (images.length > IMAGES_PER_MESSAGE) {
    throw new ImageError(`A message carries at most ${IMAGES_PER_MESSAGE} images.`, 'invalid');
  }
  if (images.length + files.length > ATTACHMENTS_PER_MESSAGE) {
    throw new ImageError(
      `A message carries at most ${ATTACHMENTS_PER_MESSAGE} attachments, images and files together.`,
      'invalid',
    );
  }
  const taken = await sequelize.transaction(async (transaction) => {
    const imageRows = await sequelize.query<{ id: string; mime: ImageMime; data: Buffer }>(
      `UPDATE "sessionImages"
       SET "messageId" = $1, "position" = array_position($4::uuid[], "id") - 1
       WHERE "id" = ANY($4::uuid[]) AND "sessionId" = $2 AND "userId" = $3
         AND "source" IN ('user', 'forward') AND "messageId" IS NULL
       RETURNING "id", "mime", "data"`,
      { bind: [id, sessionId, userId, images], type: QueryTypes.SELECT, transaction },
    );
    const fileRows = await sequelize.query<{
      id: string;
      name: string;
      kind: FileKind;
      data: Buffer;
      text: string | null;
    }>(
      `UPDATE "sessionFiles"
       SET "messageId" = $1, "position" = array_position($4::uuid[], "id") - 1
       WHERE "id" = ANY($4::uuid[]) AND "sessionId" = $2 AND "userId" = $3
         AND "source" IN ('user', 'forward') AND "messageId" IS NULL
       RETURNING "id", "name", "kind", "data", "text"`,
      { bind: [id, sessionId, userId, files], type: QueryTypes.SELECT, transaction },
    );
    // a refusal rolls the whole claim back
    if (imageRows.length !== images.length || fileRows.length !== files.length) {
      throw new ImageError(CLAIM_REFUSED, 'conflict');
    }
    return { imageRows, fileRows };
  });
  const imageById = new Map(taken.imageRows.map((row) => [row.id, row]));
  const fileById = new Map(taken.fileRows.map((row) => [row.id, row]));
  return {
    id,
    images: images.flatMap((imageId) => {
      const row = imageById.get(imageId);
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
    files: files.flatMap((fileId) => {
      const row = fileById.get(fileId);
      return row === undefined ? [] : [promptFileOf(row, id)];
    }),
  };
};

// The attachments a failed send gave back, by the error it failed with: the refusal frame names
// them (transport/ws/sessions.ts), so the client puts back only attachments that are free to send
// again.
const freedBy = new WeakMap<
  object,
  { images: ReadonlyArray<string>; files: ReadonlyArray<string> }
>();

export const freedAttachmentsOf = (
  error: unknown,
): { images: ReadonlyArray<string>; files: ReadonlyArray<string> } | undefined =>
  typeof error === 'object' && error !== null ? freedBy.get(error) : undefined;

// Gives back the attachments a claim took, for a send that failed before its message was handed over.
export const releaseClaim = async (sessionId: string, claimId: string): Promise<void> => {
  for (const table of ATTACHMENT_TABLES) {
    await sequelize.query(
      `UPDATE "${table}" SET "messageId" = NULL, "position" = NULL
       WHERE "sessionId" = $1 AND "messageId" = $2`,
      { bind: [sessionId, claimId] },
    );
  }
};

export const LINK_RETRIES_MS = [50, 250, 1000];

// Each session's last link, which the next one waits for; it never rejects.
const linking = new Map<string, Promise<void>>();

type LinkedRow<Row> = Row & { position: number; wasMessage: string; wasPosition: number | null };

// The only tables a link or a release writes: a fixed pair, never a name from outside.
const ATTACHMENT_TABLES = ['sessionImages', 'sessionFiles'] as const;
type AttachmentTable = (typeof ATTACHMENT_TABLES)[number];

const writeLink = async <Row extends { id: string }>(
  link: Pick<
    Link<Row, unknown>,
    'table' | 'columns' | 'sessionId' | 'messageId' | 'ids' | 'accepted'
  >,
): Promise<Array<LinkedRow<Row>>> => {
  const { table, columns, sessionId, messageId, ids, accepted } = link;
  return sequelize.query<LinkedRow<Row>>(
    `UPDATE "${table}" AS "i"
     SET "messageId" = $1, "position" = array_position($3::uuid[], "i"."id") - 1
     FROM (
       SELECT "id", "messageId", "position" FROM "${table}"
       WHERE "id" = ANY($3::uuid[]) AND "sessionId" = $2 AND "messageId" = ANY($4::uuid[])
       FOR NO KEY UPDATE
     ) AS "was"
     WHERE "i"."id" = "was"."id"
     RETURNING ${columns('i')},
       "i"."position", "was"."messageId" AS "wasMessage", "was"."position" AS "wasPosition"`,
    { bind: [messageId, sessionId, ids, accepted], type: QueryTypes.SELECT },
  );
};

interface Link<Row, View> {
  table: AttachmentTable;
  columns: (alias: string) => string;
  toView: (row: Row) => View;
  noun: 'images' | 'files';
  sessionId: string;
  messageId: string;
  ids: Array<string>;
  // the ids the rows may still be under: every id these attachments were claimed or linked under
  accepted: Array<string>;
  added: (view: View) => void;
}

const linkOnce = async <Row extends { id: string }, View>(link: Link<Row, View>): Promise<void> => {
  const { toView, noun, sessionId, messageId, ids, added } = link;
  for (let attempt = 0; ; attempt += 1) {
    try {
      const rows = await writeLink<Row>(link);
      if (rows.length !== ids.length) {
        const found = new Set(rows.map((row) => row.id));
        console.error(
          `Session ${sessionId}: ${noun} ${ids.filter((id) => !found.has(id)).join(', ')} were not under an id message ${messageId} expected, so they were not linked to it`,
        );
      }
      rows.sort((a, b) => a.position - b.position);
      for (const row of rows) {
        if (row.wasMessage !== messageId || row.wasPosition !== row.position) added(toView(row));
      }
      return;
    } catch (error) {
      const wait = LINK_RETRIES_MS[attempt];
      if (wait === undefined) {
        console.error(
          `Session ${sessionId}: linking ${noun} ${ids.join(', ')} to message ${messageId} failed ${attempt + 1} times; they will show without their message`,
          error,
        );
        return;
      }
      await Bun.sleep(wait);
    }
  }
};

const acceptedOf = (links: ReadonlyArray<{ links: Array<string> }>): Array<string> => [
  ...new Set(links.flatMap(({ links: own }) => own)),
];

/*
 * Links the attachments to `messageId`, positioned in this order, after every link the session
 * asked for before (see the header). Returns at once: the link runs in the session's line.
 */
export const linkAttachments = (
  sessionId: string,
  messageId: string,
  attachments: { images: ReadonlyArray<PromptImage>; files: ReadonlyArray<PromptFile> },
  added: Added,
): void => {
  const { images, files } = attachments;
  if (images.length === 0 && files.length === 0) return;
  for (const attachment of [...images, ...files]) {
    if (!attachment.links.includes(messageId)) attachment.links.push(messageId);
  }
  const before = linking.get(sessionId) ?? Promise.resolve();
  const run = before.then(async () => {
    if (images.length > 0) {
      await linkOnce<ImageRow, SessionImage>({
        table: 'sessionImages',
        columns: imageColumns,
        toView: toImage,
        noun: 'images',
        sessionId,
        messageId,
        ids: images.map(({ imageId }) => imageId),
        accepted: acceptedOf(images),
        added: added.image,
      });
    }
    if (files.length > 0) {
      await linkOnce<FileRow, SessionFile>({
        table: 'sessionFiles',
        columns: fileColumns,
        toView: toFile,
        noun: 'files',
        sessionId,
        messageId,
        ids: files.map(({ fileId }) => fileId),
        accepted: acceptedOf(files),
        added: added.file,
      });
    }
  });
  linking.set(sessionId, run);
  // linkOnce never rejects; the line is forgotten once its last link is done
  run
    .finally(() => {
      if (linking.get(sessionId) === run) linking.delete(sessionId);
    })
    .catch(() => undefined);
};

/*
 * A continued session's hand-over of a message with images or files (sessions/dispatch.ts): claims
 * them, runs `handOver` with them and a `told` for its onSent, and gives them back when it fails
 * before the message was handed over. `told` links them to the id the sender is told (see the
 * header).
 */
export const handOverWithAttachments = async (
  owner: {
    userId: number;
    sessionId: string;
    imageIds: ReadonlyArray<string>;
    fileIds: ReadonlyArray<string>;
  },
  added: Added,
  handOver: (
    claimed: { images: Array<PromptImage>; files: Array<PromptFile> },
    told: (id: string) => void,
  ) => Promise<void>,
): Promise<void> => {
  const { userId, sessionId, imageIds, fileIds } = owner;
  const claim = await claimAttachments(userId, sessionId, imageIds, fileIds);
  const state = { handed: false };
  try {
    await handOver({ images: claim.images, files: claim.files }, (id) => {
      state.handed = true;
      linkAttachments(sessionId, id, claim, added);
    });
  } catch (error) {
    if (!state.handed && (claim.images.length > 0 || claim.files.length > 0)) {
      await releaseClaim(sessionId, claim.id);
      if (typeof error === 'object' && error !== null) {
        freedBy.set(error, {
          images: claim.images.map(({ imageId }) => imageId),
          files: claim.files.map(({ fileId }) => fileId),
        });
      }
    }
    throw error;
  }
};

// For claude/execute.ts: links the attachments a pushed prompt carries to the uuid it was pushed
// under, and answers that uuid.
export const pushStamper =
  (sessionId: string, added: Added) =>
  (id: string, pushed: TurnPrompt): string => {
    linkAttachments(sessionId, id, { images: imagesOf(pushed), files: filesOf(pushed) }, added);
    return id;
  };
