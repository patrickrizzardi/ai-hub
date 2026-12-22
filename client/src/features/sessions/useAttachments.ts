import { useCallback, useEffect, useRef, useState } from 'react';

import { inBackground } from '@/lib/background';

import { useTransport } from '../library/api/http';
import { discard, imageUrl, runUpload } from './api/uploads';
import type { Attachment, Sendable, UploadEvent, UploadPhase } from './logic/upload';
import {
  admit,
  attachmentKindOf,
  isImageType,
  overflowNotice,
  readyToSend,
  refusalOf,
  uploadStep,
} from './logic/upload';

/** An attachment as the composer draws it: its upload's state and a thumbnail of the picked file. */
export interface ShownAttachment extends Attachment {
  /** An object URL of the file the user picked; null where the browser makes none. */
  readonly preview: string | null;
}

export interface Attachments {
  /** What waits in each session's box, in the order it was attached. */
  readonly of: (sessionId: string) => ReadonlyArray<ShownAttachment>;
  /** Attaches files to a session's box; the notice to show when some did not fit, else null. */
  readonly add: (sessionId: string, files: ReadonlyArray<File>) => string | null;
  /** Takes one off the box, stopping its upload and dropping what the server holds of it. */
  readonly remove: (sessionId: string, key: string) => void;
  /** Resumes a broken upload from what the server holds. */
  readonly retry: (sessionId: string, key: string) => void;
  /** Empties a session's box as its message goes, handing back the images and files it carries. */
  readonly take: (sessionId: string) => Sendable;
  /** Puts finished uploads back in a session's box, ahead of what it holds: a refused send's. */
  readonly restore: (sessionId: string, back: Sendable) => void;
}

interface Held {
  /** The picked file; null for an upload handed back by a refused send, which is already up. */
  readonly file: File | null;
  readonly preview: string | null;
  controller: AbortController | null;
}

/** A thumbnail's source for a picked image; a file that is not an image has none (it gets a tile). */
const previewOf = (file: File): string | null => {
  if (!isImageType(file.type)) {
    return null;
  }
  try {
    return URL.createObjectURL(file);
  } catch {
    return null;
  }
};

const revoke = (url: string | null): void => {
  if (url !== null) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // nothing held
    }
  }
};

const discardTargetOf = (phase: UploadPhase): Parameters<typeof discard>[1] | null => {
  if (phase.kind === 'done') {
    return 'image' in phase ? { imageId: phase.image.id } : { fileId: phase.file.id };
  }
  return (phase.kind === 'uploading' || phase.kind === 'failed') && phase.uploadId !== null
    ? { uploadId: phase.uploadId }
    : null;
};

/**
 * The images and files waiting in each session's message box, each uploading on its own as soon as
 * it is attached. A box keeps them while another session is open, as its text draft is kept.
 */
export const useAttachments = (): Attachments => {
  const transport = useTransport();
  const [boxes, setBoxes] = useState<Readonly<Record<string, ReadonlyArray<Attachment>>>>({});
  const held = useRef(new Map<string, Held>());
  const latest = useRef(boxes);
  latest.current = boxes;
  const counter = useRef(0);

  const step = useCallback((sessionId: string, key: string, event: UploadEvent): void => {
    setBoxes((all) => ({
      ...all,
      [sessionId]: (all[sessionId] ?? []).map((attachment) =>
        attachment.key === key
          ? { ...attachment, phase: uploadStep(attachment.phase, event) }
          : attachment,
      ),
    }));
  }, []);

  const upload = useCallback(
    (sessionId: string, key: string, uploadId: string | null): void => {
      const own = held.current.get(key);
      if (own?.file === null || own === undefined) {
        return;
      }
      const { file } = own;
      own.controller?.abort();
      const controller = new AbortController();
      own.controller = controller;
      inBackground(
        runUpload({
          transport,
          sessionId,
          file,
          uploadId,
          signal: controller.signal,
          emit: (event) => {
            if (!controller.signal.aborted) {
              step(sessionId, key, event);
            }
          },
        }),
      );
    },
    [transport, step],
  );

  // a page left mid-upload stops its uploads and drops what the server holds of them, a failed one's too
  useEffect(
    () => (): void => {
      for (const [key, own] of held.current) {
        own.controller?.abort();
        revoke(own.preview);
        const attachment = Object.values(latest.current)
          .flat()
          .find((one) => one.key === key);
        const phase = attachment?.phase;
        if (phase !== undefined) {
          const target = discardTargetOf(phase);
          if (target !== null) {
            inBackground(discard(transport, target));
          }
        }
      }
      held.current.clear();
    },
    [transport],
  );

  const of = useCallback(
    (sessionId: string): ReadonlyArray<ShownAttachment> =>
      (boxes[sessionId] ?? []).map((attachment) => ({
        ...attachment,
        preview: held.current.get(attachment.key)?.preview ?? null,
      })),
    [boxes],
  );

  return {
    of,
    add: (sessionId, files) => {
      const { admitted, turnedAway } = admit(latest.current[sessionId] ?? [], files);
      const fresh = admitted.map((file): Attachment => {
        counter.current += 1;
        const key = `attachment-${counter.current}`;
        held.current.set(key, { file, preview: previewOf(file), controller: null });
        const reason = refusalOf(file);
        const unsupported = attachmentKindOf(file) === null;
        const phase: UploadPhase =
          reason === null
            ? { kind: 'queued' }
            : { kind: 'refused', reason, ...(unsupported ? { unsupported: true as const } : {}) };
        return {
          key,
          name: file.name === '' ? 'pasted-image.png' : file.name,
          bytes: file.size,
          mime: file.type,
          phase,
        };
      });
      const next = [...(latest.current[sessionId] ?? []), ...fresh];
      latest.current = { ...latest.current, [sessionId]: next };
      setBoxes(latest.current);
      for (const attachment of fresh) {
        if (attachment.phase.kind === 'queued') {
          upload(sessionId, attachment.key, null);
        }
      }
      return turnedAway > 0 ? overflowNotice : null;
    },
    remove: (sessionId, key) => {
      const attachment = (latest.current[sessionId] ?? []).find((one) => one.key === key);
      const own = held.current.get(key);
      own?.controller?.abort();
      revoke(own?.preview ?? null);
      held.current.delete(key);
      const target = attachment === undefined ? null : discardTargetOf(attachment.phase);
      if (target !== null) {
        inBackground(discard(transport, target));
      }
      setBoxes((all) => ({
        ...all,
        [sessionId]: (all[sessionId] ?? []).filter((one) => one.key !== key),
      }));
    },
    retry: (sessionId, key) => {
      const attachment = (latest.current[sessionId] ?? []).find((one) => one.key === key);
      if (attachment?.phase.kind !== 'failed') {
        return;
      }
      const { uploadId } = attachment.phase;
      step(sessionId, key, { type: 'retry' });
      upload(sessionId, key, uploadId);
    },
    take: (sessionId) => {
      const box = latest.current[sessionId] ?? [];
      for (const attachment of box) {
        const own = held.current.get(attachment.key);
        own?.controller?.abort();
        revoke(own?.preview ?? null);
        held.current.delete(attachment.key);
      }
      latest.current = { ...latest.current, [sessionId]: [] };
      setBoxes(latest.current);
      return readyToSend(box);
    },
    restore: (sessionId, { images, files }) => {
      const handedBack = (
        attachment: Omit<Attachment, 'key'>,
        preview: string | null,
      ): Attachment => {
        counter.current += 1;
        const key = `attachment-${counter.current}`;
        held.current.set(key, { file: null, preview, controller: null });
        return { key, ...attachment };
      };
      const back = [
        ...images.map((image) =>
          handedBack(
            {
              name: image.name,
              bytes: image.bytes,
              mime: image.mime,
              phase: { kind: 'done', image },
            },
            imageUrl(image.id),
          ),
        ),
        ...files.map((file) =>
          handedBack(
            { name: file.name, bytes: file.bytes, mime: file.mime, phase: { kind: 'done', file } },
            null,
          ),
        ),
      ];
      latest.current = {
        ...latest.current,
        [sessionId]: [...back, ...(latest.current[sessionId] ?? [])],
      };
      setBoxes(latest.current);
    },
  };
};
