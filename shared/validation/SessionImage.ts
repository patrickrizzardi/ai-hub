import * as v from 'valibot';
import { FILE_MAX_BYTES, SessionFileSchema } from './SessionFile';

/*
 * Images in a session's chat: the ones the user attaches to a message, and the ones an agent shares
 * with the share_image tool. The user's PDFs, text files and Office documents are files, not images:
 * SessionFile.ts holds their contract, and they go up through the upload routes below too (an
 * announced type that is not an image type makes a file upload, and its answers carry `file`
 * where an image's carry `image`). Every route is under /api/v1, needs the session owner's sign-in, and
 * answers 404 for an image, an upload or a session that is not the caller's.
 *
 * Only PNG, JPEG, GIF and WebP are taken, never SVG, at most IMAGE_MAX_BYTES each and
 * IMAGES_PER_MESSAGE on one message. A user's image goes up in chunks, so a dropped connection
 * resumes from what the server already holds instead of starting again:
 *
 * POST   /sessions/:id/uploads              body CreateUpload -> 201 { upload: Upload }, received 0.
 *                                           400 with a sentence to show for a type not taken or a
 *                                           size over the limit.
 * GET    /uploads/:uploadId                 -> { upload: Upload }: where to resume. Once the upload
 *                                           has become an image, { image: SessionImage } instead,
 *                                           so a client whose answer to the last chunk was lost
 *                                           still gets the image.
 * PUT    /media/uploads/:uploadId/chunk?offset=N
 *                                           body: the chunk's bytes, as UPLOAD_CHUNK_ENCODING says
 *                                           -> { upload: Upload } while bytes are still missing, or
 *                                           { image: SessionImage } for the chunk that completes it,
 *                                           once the server has checked the bytes are the type named
 *                                           and read the size. `offset` must equal `received`; a
 *                                           409 answers { upload: Upload } with where the server
 *                                           is, so the client sends from there. A chunk is at most
 *                                           UPLOAD_CHUNK_BYTES. 400 with a sentence to show when
 *                                           the finished bytes are not the type named.
 * DELETE /uploads/:uploadId                 -> 204: abandons an unfinished upload.
 * DELETE /images/:imageId                   -> 204: removes an image not yet sent (messageId null);
 *                                           409 once it rides in a message.
 * GET    /sessions/:id/images               -> SessionImageList, oldest first: every image of the
 *                                           session and its hand-off chain, sent or shared. A client reads it on load and
 *                                           after every reconnect, and adds `imageAdded` events
 *                                           (SessionEvent.ts) to it between reads.
 * GET    /media/images/:imageId             -> the image's bytes, with the type the server found in
 *                                           them, nosniff, and a private, immutable cache header.
 *
 * The two /media routes carry raw bytes, so a listener of their own serves them (a framework that
 * reads bodies as text would mangle them); the dev server proxies /api/v1/media to it, so the
 * browser sees one origin and its sign-in cookie, and an <img> can point at the image route.
 *
 * A forwarded image (source `forward`, the forward_image tool) is stored in the receiving session
 * with its own copy of the bytes, riding in the hub message that carries it (messageId set from the
 * start), and shows up in this list, in `imageAdded` and under that message in the transcript like
 * any other image; forwardedBySessionId and forwardedByAgentName say who sent it.
 *
 * A finished upload is an image with messageId null until a `send` frame carries its id
 * (Socket.ts); the message then holds it, and the session's `imageAdded` reports it with its
 * messageId set.
 */

export const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const IMAGES_PER_MESSAGE = 8;
export const UPLOAD_CHUNK_BYTES = 512 * 1024;

/**
 * How a chunk's bytes travel in the PUT body: `raw` is the bytes themselves as
 * application/octet-stream, `base64` a JSON body { data: <base64> }. The client and the server
 * both read this one constant.
 */
export const UPLOAD_CHUNK_ENCODING: 'raw' | 'base64' = 'raw';

export const ImageMimeSchema = v.picklist(IMAGE_MIMES);

export const SessionImageSchema = v.object({
  id: v.pipe(v.string(), v.uuid()),
  sessionId: v.pipe(v.string(), v.uuid()),
  // `user`: attached to a message by the owner. `agent`: shared by the session's agent.
  // `forward`: passed to this session by another session's agent (forward_image); the three
  // forwarded fields below say by whom.
  source: v.picklist(['user', 'agent', 'forward']),
  // the file's name as the user's browser gave it; for an agent's image, the file name of `path`
  name: v.string(),
  mime: ImageMimeSchema,
  bytes: v.number(),
  width: v.number(),
  height: v.number(),
  // where the agent saved it: relative to its working directory, or absolute in its sandbox /tmp
  // or HOME; null for a user's image
  path: v.nullable(v.string()),
  // the transcript message it rides in; null while a user's image waits to be sent
  messageId: v.nullable(v.pipe(v.string(), v.uuid())),
  // A forward only, null for any other image. The sender's session and agent name are text kept
  // with the image, so the tag survives the sender's session being deleted; the original image
  // is null once that one is deleted.
  forwardedFromImageId: v.nullable(v.pipe(v.string(), v.uuid())),
  forwardedBySessionId: v.nullable(v.string()),
  forwardedByAgentName: v.nullable(v.string()),
  // ISO timestamp
  createdAt: v.string(),
});

// A Postgres text column refuses a NUL, so one would fail the insert after the request was taken.
const hasNoNul = (text: string): boolean => !text.includes('\u0000');

export const CreateUploadSchema = v.object({
  name: v.pipe(
    v.string(),
    v.trim(),
    v.nonEmpty(),
    v.maxLength(255),
    v.check(hasNoNul, 'A file name cannot hold a NUL character.'),
  ),
  // An image type for an image; anything else (or '') is a file's hint (SessionFile.ts).
  mime: v.pipe(v.string(), v.maxLength(127), v.check(hasNoNul)),
  // up to the largest file; the cap of the kind the name and type make is checked on top of this
  bytes: v.pipe(v.number(), v.safeInteger(), v.minValue(1), v.maxValue(FILE_MAX_BYTES)),
});

export const UploadSchema = v.object({
  id: v.pipe(v.string(), v.uuid()),
  received: v.number(),
  bytes: v.number(),
});

export const UploadAnswerSchema = v.object({ upload: UploadSchema });
export const ChunkAnswerSchema = v.union([
  UploadAnswerSchema,
  v.object({ image: SessionImageSchema }),
  v.object({ file: SessionFileSchema }),
]);
export const SessionImageListSchema = v.object({ images: v.array(SessionImageSchema) });

export type ImageMime = v.InferOutput<typeof ImageMimeSchema>;
export type SessionImage = v.InferOutput<typeof SessionImageSchema>;
export type CreateUpload = v.InferOutput<typeof CreateUploadSchema>;
export type Upload = v.InferOutput<typeof UploadSchema>;
export type ChunkAnswer = v.InferOutput<typeof ChunkAnswerSchema>;
export type SessionImageList = v.InferOutput<typeof SessionImageListSchema>;
