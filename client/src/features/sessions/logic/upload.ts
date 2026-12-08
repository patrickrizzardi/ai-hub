import type { FileKind, SessionFile } from '@shared/validation/SessionFile';
import {
  ATTACHMENTS_PER_MESSAGE,
  FILE_MAX_BYTES_OF_KIND,
  kindOfFileName,
} from '@shared/validation/SessionFile';
import type { SessionImage } from '@shared/validation/SessionImage';
import { IMAGE_MAX_BYTES, IMAGE_MIMES, UPLOAD_CHUNK_BYTES } from '@shared/validation/SessionImage';

import { assertNever } from '@/lib/assertNever';

import { extensionOf } from './fileTypes';

/*
 * An image or file the user is attaching to a message, from the moment it is picked to the moment
 * the message carries it. Images and files go up by the same routes and through the same states.
 * Pure: the uploader (api/uploads.ts) does the requests and feeds each answer in here, and the
 * composer draws what comes out.
 *
 *   queued ──started──▶ uploading(received) ──finished──▶ done(image | file)
 *      │  └─broke─▶ failed  │   ▲      │
 *      │               chunk / synced (409: the server's received)
 *      │                   │          └──broke──▶ failed(retryable) ──retry──▶ uploading
 *      └──────────── refused(reason) ◀── the server said no (type, size, bytes not what the name says)
 *
 * A file the browser hands over that is not a type the hub takes, or is over the size limit, is
 * refused before anything is sent.
 */

/** What a finished upload became: an image, or a file (a PDF, text or Office document). */
export type Finished = { readonly image: SessionImage } | { readonly file: SessionFile };

export type UploadPhase =
  | { readonly kind: 'queued' }
  | { readonly kind: 'uploading'; readonly uploadId: string | null; readonly received: number }
  | ({ readonly kind: 'done' } & Finished)
  /** The connection broke: Retry resumes from what the server holds of `uploadId`. */
  | {
      readonly kind: 'failed';
      readonly uploadId: string | null;
      readonly received: number;
      readonly message: string;
    }
  | {
      readonly kind: 'refused';
      readonly reason: string;
      /** The hub takes no file of this name: the box lists what it does take, once, under the chips. */
      readonly unsupported?: true;
    };

export interface Attachment {
  /** Unique within the page, for the chip's key and every action on it. */
  readonly key: string;
  readonly name: string;
  readonly bytes: number;
  readonly mime: string;
  readonly phase: UploadPhase;
}

export type UploadEvent =
  | { readonly type: 'started'; readonly uploadId: string; readonly received: number }
  | { readonly type: 'chunk'; readonly received: number }
  /** The server's offset differed from the one sent (409): carry on from where it is. */
  | { readonly type: 'synced'; readonly received: number }
  | ({ readonly type: 'finished' } & Finished)
  | { readonly type: 'broke'; readonly message: string }
  | { readonly type: 'refused'; readonly reason: string }
  | { readonly type: 'retry' };

/** Where an attachment goes on an event; an event its phase does not expect leaves it as it is. */
export const uploadStep = (phase: UploadPhase, event: UploadEvent): UploadPhase => {
  switch (event.type) {
    case 'started':
      return phase.kind === 'queued' || phase.kind === 'uploading'
        ? { kind: 'uploading', uploadId: event.uploadId, received: event.received }
        : phase;
    case 'chunk':
    case 'synced':
      return phase.kind === 'uploading' ? { ...phase, received: event.received } : phase;
    case 'finished':
      if (phase.kind !== 'uploading' && phase.kind !== 'queued') {
        return phase;
      }
      return 'image' in event
        ? { kind: 'done', image: event.image }
        : { kind: 'done', file: event.file };
    case 'broke':
      if (phase.kind === 'queued') {
        return { kind: 'failed', uploadId: null, received: 0, message: event.message };
      }
      return phase.kind === 'uploading'
        ? {
            kind: 'failed',
            uploadId: phase.uploadId,
            received: phase.received,
            message: event.message,
          }
        : phase;
    case 'refused':
      return phase.kind === 'done' ? phase : { kind: 'refused', reason: event.reason };
    case 'retry':
      return phase.kind === 'failed'
        ? { kind: 'uploading', uploadId: phase.uploadId, received: phase.received }
        : phase;
    default:
      return assertNever(event);
  }
};

/** The next chunk to send from `received`: its first byte and the byte after its last. */
export const nextChunk = (
  received: number,
  bytes: number,
  size = UPLOAD_CHUNK_BYTES,
): { readonly start: number; readonly end: number } | null =>
  received >= bytes ? null : { start: received, end: Math.min(bytes, received + size) };

/** A size in the words the chips use: "96 KB", "1.2 MB". */
export const formatBytes = (bytes: number): string =>
  bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;

const takenImageTypes: ReadonlySet<string> = new Set(IMAGE_MIMES);

/** Whether a type, as the browser announces it, is one of the image types the hub takes. */
export const isImageType = (mime: string): boolean => takenImageTypes.has(mime);

/** What the browser says about a picked file: all a refusal reads. */
export interface FileFacts {
  readonly name: string;
  readonly type: string;
  readonly size: number;
}

/**
 * What the hub will take a picked file as: an image by its announced type (as the hub reads it),
 * else a file by its name's extension; null for a name that is neither.
 */
export const attachmentKindOf = (file: FileFacts): 'image' | FileKind | null =>
  isImageType(file.type) ? 'image' : kindOfFileName(file.name);

/** The format in a refusal: the extension in capitals, or "This file" for a name with none. */
const formatName = (name: string): string => {
  const extension = extensionOf(name);
  return extension === null ? 'This file' : extension.toUpperCase();
};

/** The most a kind of attachment may be, in bytes, and the words for that limit. */
const limitOf = (kind: 'image' | FileKind): number =>
  kind === 'image' ? IMAGE_MAX_BYTES : FILE_MAX_BYTES_OF_KIND[kind];

const limitWords = (bytes: number): string =>
  bytes >= 1024 * 1024 ? `${bytes / (1024 * 1024)} MB` : `${bytes / 1024} KB`;

/**
 * Why the hub would refuse a file before any of it is sent, in a sentence to show on its chip;
 * null when it can go. A PDF's page count and an Office file's converted text are only known once
 * the bytes are there: the hub refuses those with its own sentence.
 */
export const refusalOf = (file: FileFacts): string | null => {
  const kind = attachmentKindOf(file);
  if (kind === null) {
    return `${formatName(file.name)} can’t be attached.`;
  }
  const limit = limitOf(kind);
  if (file.size > limit) {
    return `${formatBytes(file.size)}. The limit is ${limitWords(limit)}.`;
  }
  if (file.size === 0) {
    return 'This file is empty.';
  }
  return null;
};

/** Every attachment that will go with the message, refused ones aside. */
const counted = (attachments: ReadonlyArray<Attachment>): number =>
  attachments.filter((attachment) => attachment.phase.kind !== 'refused').length;

/**
 * How many of `incoming` more attachments fit beside `attachments`, refused files not counting: the
 * rest are turned away with `overflowNotice`. A refused file still takes a chip, so its reason
 * shows, and never counts toward the limit.
 */
export const admit = <Picked extends FileFacts>(
  attachments: ReadonlyArray<Attachment>,
  incoming: ReadonlyArray<Picked>,
): { readonly admitted: ReadonlyArray<Picked>; readonly turnedAway: number } => {
  let room = ATTACHMENTS_PER_MESSAGE - counted(attachments);
  const admitted: Array<Picked> = [];
  let turnedAway = 0;
  for (const file of incoming) {
    if (refusalOf(file) !== null) {
      admitted.push(file);
    } else if (room > 0) {
      admitted.push(file);
      room -= 1;
    } else {
      turnedAway += 1;
    }
  }
  return { admitted, turnedAway };
};

export const overflowNotice = `${ATTACHMENTS_PER_MESSAGE} attachments per message. Send these, then add more.`;

/**
 * Why the message cannot go yet, for the Send button's tooltip; null when it can. Every attachment
 * still uploading or broken holds it back; a refused one is left behind and does not.
 */
export const sendHold = (attachments: ReadonlyArray<Attachment>): string | null => {
  const uploading = attachments.filter(
    (attachment) => attachment.phase.kind === 'uploading' || attachment.phase.kind === 'queued',
  ).length;
  if (uploading > 0) {
    return `Waiting for ${uploading} ${uploading === 1 ? 'upload' : 'uploads'} to finish`;
  }
  const failed = attachments.filter((attachment) => attachment.phase.kind === 'failed').length;
  if (failed > 0) {
    return `${failed} ${failed === 1 ? 'upload' : 'uploads'} stopped. Retry or remove ${failed === 1 ? 'it' : 'them'} to send.`;
  }
  return null;
};

/** The images that go with the message: every finished image upload, in the order attached. */
export const readyImages = (attachments: ReadonlyArray<Attachment>): Array<SessionImage> =>
  attachments.flatMap((attachment) =>
    attachment.phase.kind === 'done' && 'image' in attachment.phase ? [attachment.phase.image] : [],
  );

/** The files that go with the message: every finished file upload, in the order attached. */
export const readyFiles = (attachments: ReadonlyArray<Attachment>): Array<SessionFile> =>
  attachments.flatMap((attachment) =>
    attachment.phase.kind === 'done' && 'file' in attachment.phase ? [attachment.phase.file] : [],
  );

/** The images and files a message carries: what a send hands over and a refused send gives back. */
export interface Sendable {
  readonly images: ReadonlyArray<SessionImage>;
  readonly files: ReadonlyArray<SessionFile>;
}

/** Everything in the box that is ready to go with a message. */
export const readyToSend = (attachments: ReadonlyArray<Attachment>): Sendable => ({
  images: readyImages(attachments),
  files: readyFiles(attachments),
});

/** How far an attachment has got, 0 to 100, for its bar. */
export const percentOf = (attachment: Attachment): number => {
  const { phase } = attachment;
  if (phase.kind === 'done') {
    return 100;
  }
  if (phase.kind === 'uploading' || phase.kind === 'failed') {
    return attachment.bytes === 0 ? 0 : Math.floor((phase.received / attachment.bytes) * 100);
  }
  return 0;
};
