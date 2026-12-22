import { SessionFileSchema } from '@shared/validation/SessionFile';
import type { Upload } from '@shared/validation/SessionImage';
import {
  SessionImageSchema,
  UPLOAD_CHUNK_ENCODING,
  UploadAnswerSchema,
} from '@shared/validation/SessionImage';
import * as v from 'valibot';

import type { Transport } from '../../library/api/http';
import { apiBase } from '../../library/api/http';
import type { Finished, UploadEvent } from '../logic/upload';
import { nextChunk } from '../logic/upload';

/*
 * The requests behind one image or file the user attaches (shared/validation/SessionImage.ts and
 * SessionFile.ts, which share these routes): start an upload, send its chunks in order, and resume from what the server holds when a chunk does not
 * get through. The bar moves per chunk the server acknowledges: fetch reports no progress while a
 * body is going up, and a chunk is small enough that its steps read as smooth.
 */

/** Where an image's bytes are read from, for an <img> or a download. */
export const imageUrl = (imageId: string): string => `${apiBase}/media/images/${imageId}`;

/**
 * Where a file's original bytes are read from. A PDF and text open inline in a tab; an Office
 * file is served as an attachment, so the same address downloads it.
 */
export const fileUrl = (fileId: string): string => `${apiBase}/media/files/${fileId}`;

/**
 * One chunk as the PUT body carries it. The spike's verdict on how bytes travel is
 * UPLOAD_CHUNK_ENCODING, read here and nowhere else in the client.
 */
export const encodeChunk = async (
  chunk: Blob,
): Promise<{ readonly body: BodyInit; readonly headers: Record<string, string> }> => {
  if (UPLOAD_CHUNK_ENCODING === 'raw') {
    return { body: chunk, headers: { 'content-type': 'application/octet-stream' } };
  }
  const bytes = new Uint8Array(await chunk.arrayBuffer());
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return {
    body: JSON.stringify({ data: btoa(binary) }),
    headers: { 'content-type': 'application/json' },
  };
};

/** How many times a broken chunk is resumed on its own before the chip offers Retry. */
const autoResumes = 2;

interface Answer {
  readonly status: number;
  readonly body: unknown;
}

/** A refusal's sentence: the server's `error`, else a plain one. */
const errorOf = (answer: Answer): string => {
  const { error } = (answer.body ?? {}) as { error?: unknown };
  return typeof error === 'string' ? error : `The hub refused this file (${answer.status}).`;
};

const uploadOf = (body: unknown): Upload | null => {
  const answer = v.safeParse(UploadAnswerSchema, body);
  return answer.success ? answer.output.upload : null;
};

const ImageAnswerSchema = v.object({ image: SessionImageSchema });
const FileAnswerSchema = v.object({ file: SessionFileSchema });

/** The image or file a body carries once the upload has become one; null while bytes are missing. */
const finishedOf = (body: unknown): Finished | null => {
  const image = v.safeParse(ImageAnswerSchema, body);
  if (image.success) {
    return image.output;
  }
  const file = v.safeParse(FileAnswerSchema, body);
  return file.success ? file.output : null;
};

export interface UploadRun {
  readonly transport: Transport;
  readonly sessionId: string;
  readonly file: Blob & { readonly name: string; readonly type: string };
  /** An upload already started (a retry): resumed from what the server holds of it. */
  readonly uploadId: string | null;
  readonly emit: (event: UploadEvent) => void;
  /** Aborted when the attachment is removed: the run stops without a word. */
  readonly signal: AbortSignal;
  /** Waits before a resume; tests pass one that does not. */
  readonly pause?: (ms: number) => Promise<void>;
}

const realPause = async (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** One request of the upload; its body read as JSON when it has one. Throws when the network does. */
const call = async (
  run: UploadRun,
  method: string,
  path: string,
  init: RequestInit = {},
): Promise<Answer> => {
  const response = await run.transport.fetch(`${apiBase}${path}`, {
    ...init,
    method,
    signal: run.signal,
  });
  if (response.status === 401) {
    run.transport.onSessionLost?.();
  }
  const text = response.status === 204 ? '' : await response.text();
  try {
    return { status: response.status, body: text === '' ? undefined : JSON.parse(text) };
  } catch {
    return { status: response.status, body: undefined };
  }
};

const isRefusal = (status: number): boolean => status >= 400 && status < 500 && status !== 408;

/**
 * What the server holds of an upload: how far it got, or the image or file it became when the
 * answer to the last chunk was lost; null when it holds neither (gone, or unreachable).
 */
const resumePoint = async (run: UploadRun, id: string): Promise<Upload | Finished | null> => {
  try {
    const answer = await call(run, 'GET', `/uploads/${id}`);
    const finished = finishedOf(answer.body);
    if (answer.status !== 200) {
      return null;
    }
    return finished ?? uploadOf(answer.body);
  } catch {
    return null;
  }
};

/** The upload to send into: the one being retried when the server still holds it, else a new one. */
const begin = async (
  run: UploadRun,
): Promise<Upload | Finished | { readonly refused: string } | null> => {
  if (run.uploadId !== null) {
    const held = await resumePoint(run, run.uploadId);
    if (held !== null) {
      return held;
    }
  }

  try {
    const answer = await call(run, 'POST', `/sessions/${run.sessionId}/uploads`, {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: run.file.name, mime: run.file.type, bytes: run.file.size }),
    });
    const upload = uploadOf(answer.body);
    if (answer.status >= 200 && answer.status < 300 && upload !== null) {
      return upload;
    }
    return isRefusal(answer.status) ? { refused: errorOf(answer) } : null;
  } catch {
    return null;
  }
};

type ChunkOutcome =
  | { readonly kind: 'finished'; readonly finished: Finished }
  | { readonly kind: 'progress' | 'conflict'; readonly received: number }
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'broken' };

/** Sends the bytes from `start` to `end` and says what came of it. */
const sendChunk = async (
  run: UploadRun,
  id: string,
  start: number,
  end: number,
): Promise<ChunkOutcome> => {
  const answer = await (async (): Promise<Answer | null> => {
    try {
      const { body, headers } = await encodeChunk(run.file.slice(start, end));
      return await call(run, 'PUT', `/media/uploads/${id}/chunk?offset=${start}`, {
        headers,
        body,
      });
    } catch {
      return null;
    }
  })();
  if (answer === null) {
    return { kind: 'broken' };
  }
  const finished = finishedOf(answer.body);
  const upload = uploadOf(answer.body);
  if (answer.status === 200 && finished !== null) {
    return { kind: 'finished', finished };
  }
  if ((answer.status === 200 || answer.status === 409) && upload !== null) {
    return { kind: answer.status === 200 ? 'progress' : 'conflict', received: upload.received };
  }
  return isRefusal(answer.status)
    ? { kind: 'refused', reason: errorOf(answer) }
    : { kind: 'broken' };
};

/** The chip's words for an upload that stopped after `received` bytes. */
const brokeAt = (received: number, size: number): UploadEvent => ({
  type: 'broke',
  message:
    received === 0 || size === 0
      ? 'The upload did not get through.'
      : `Upload stopped at ${Math.floor((received / size) * 100)}%.`,
});

/** After a chunk that broke: wait a little, then ask the server where the upload is. */
const recover = async (run: UploadRun, id: string, attempt: number): Promise<ChunkOutcome> => {
  await (run.pause ?? realPause)(1_000 * attempt);
  const held = run.signal.aborted ? null : await resumePoint(run, id);
  if (held === null) {
    return { kind: 'broken' };
  }
  if ('image' in held || 'file' in held) {
    return { kind: 'finished', finished: held };
  }
  return held.received < run.file.size
    ? { kind: 'conflict', received: held.received }
    : { kind: 'broken' };
};

/** Starts or resumes the upload and says so; null when there is nothing more to send. */
const opening = async (run: UploadRun): Promise<Upload | null> => {
  const begun = await begin(run);
  if (run.signal.aborted) {
    return null;
  }
  if (begun === null) {
    run.emit(brokeAt(0, run.file.size));
  } else if ('refused' in begun) {
    run.emit({ type: 'refused', reason: begun.refused });
  } else if ('image' in begun || 'file' in begun) {
    run.emit({ type: 'finished', ...begun });
  } else {
    run.emit({ type: 'started', uploadId: begun.id, received: begun.received });
    return begun;
  }
  return null;
};

/**
 * Uploads one image or file to the end, telling `emit` each step. Returns when it is done, refused, broke
 * past its resumes, or was aborted. Never throws.
 */
export const runUpload = async (run: UploadRun): Promise<void> => {
  const { file, emit, signal } = run;
  const begun = await opening(run);
  if (begun === null) {
    return;
  }
  let { received } = begun;
  let resumes = 0;
  // read through a call: the checks below follow awaits, after which the signal may have changed
  const stopped = (): boolean => signal.aborted;
  while (!stopped()) {
    const chunk = nextChunk(received, file.size);
    // every byte is there but no image or file came back: the chunk that finished it was lost on its way
    let outcome: ChunkOutcome =
      chunk === null ? { kind: 'broken' } : await sendChunk(run, begun.id, chunk.start, chunk.end);
    if (outcome.kind === 'broken' && resumes < autoResumes) {
      // the connection broke or the server failed: resume from what it holds, a few times
      resumes += 1;
      outcome = await recover(run, begun.id, resumes);
    } else if (outcome.kind === 'broken' && !stopped()) {
      emit(brokeAt(received, file.size));
      return;
    }
    if (stopped()) {
      return;
    }
    if (outcome.kind === 'finished' || outcome.kind === 'refused') {
      emit(
        outcome.kind === 'finished'
          ? { type: 'finished', ...outcome.finished }
          : { type: 'refused', reason: outcome.reason },
      );
      return;
    }
    if (outcome.kind !== 'broken') {
      ({ received } = outcome);
      resumes = outcome.kind === 'progress' ? 0 : resumes;
      emit({ type: outcome.kind === 'progress' ? 'chunk' : 'synced', received });
    }
  }
};

const discardPath = (
  target:
    { readonly uploadId: string } | { readonly imageId: string } | { readonly fileId: string },
): string => {
  if ('uploadId' in target) {
    return `/uploads/${target.uploadId}`;
  }
  return 'imageId' in target ? `/images/${target.imageId}` : `/files/${target.fileId}`;
};

/**
 * Abandons an upload, or removes an image or file not yet sent; a failure is left to the server's
 * cleanup.
 */
export const discard = async (
  transport: Transport,
  target:
    { readonly uploadId: string } | { readonly imageId: string } | { readonly fileId: string },
): Promise<void> => {
  const path = discardPath(target);
  try {
    await transport.fetch(`${apiBase}${path}`, { method: 'DELETE' });
  } catch {
    // nothing to tell the user: the attachment is already gone from the box
  }
};
