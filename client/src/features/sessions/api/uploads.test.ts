import { expect, test } from 'bun:test';

import { UPLOAD_CHUNK_BYTES } from '@shared/validation/SessionImage';

import type { Transport } from '../../library/api/http';
import type { UploadEvent } from '../logic/upload';
import { sessionImage } from '../testRoutes';
import { runUpload } from './uploads';

/*
 * The hub's upload routes in memory: it keeps the bytes each chunk brings, at the offset it was sent
 * for, and refuses an offset that is not where it is with 409 and its own offset, as the contract says.
 * `drop` names PUT calls (counted from 1) that never get an answer, as a connection that breaks does.
 */
const uploadId = '55555555-5555-4555-8555-555555555555';
const finishedImage = sessionImage('77777777-7777-4777-8777-000000000001', { source: 'user' });

const fakeHub = ({
  drop = [],
  heldAlready = 0,
  refuse = null,
  refuseStatus = 400,
  refuseLast = null,
  chunkStatus = null,
}: {
  readonly drop?: ReadonlyArray<number>;
  /** The status a refused POST answers with. */
  readonly refuseStatus?: number;
  /** The chunk that completes the upload is refused with this sentence, as a failed decode is. */
  readonly refuseLast?: string | null;
  /** Every PUT answers this status, with an error. */
  readonly chunkStatus?: number | null;
  /** Bytes the server holds before the first PUT, though the client thinks it holds none. */
  readonly heldAlready?: number;
  readonly refuse?: string | null;
}): {
  transport: Transport;
  held: () => Uint8Array;
  offsets: Array<number>;
  /** While true every request fails before it reaches the hub, as with the network down. */
  down: { value: boolean };
} => {
  const down = { value: false };
  let bytes = new Uint8Array(0);
  let size = 0;
  let puts = 0;
  const offsets: Array<number> = [];
  const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), { status });
  const upload = (): unknown => ({ upload: { id: uploadId, received: bytes.length, bytes: size } });
  const transport: Transport = {
    openSocket: null,
    fetch: async (input, init) => {
      if (down.value) {
        throw new TypeError('Failed to fetch');
      }
      const url = new URL(input, 'http://localhost');
      const method = init?.method ?? 'GET';
      if (method === 'POST') {
        if (refuse !== null) {
          return json({ error: refuse }, refuseStatus);
        }
        size = (JSON.parse(String(init?.body)) as { bytes: number }).bytes;
        // the server already holds bytes the client never heard about: the first PUT is a 409
        bytes = new Uint8Array(heldAlready);
        return json({ upload: { id: uploadId, received: 0, bytes: size } }, 201);
      }
      if (method === 'GET') {
        return json(bytes.length === size ? { image: finishedImage } : upload());
      }
      puts += 1;
      const offset = Number(url.searchParams.get('offset'));
      offsets.push(offset);
      const chunk = new Uint8Array(await (init?.body as Blob).arrayBuffer());
      if (offset !== bytes.length) {
        return json(upload(), 409);
      }
      if (chunkStatus !== null) {
        return json({ error: 'That chunk is too large.' }, chunkStatus);
      }
      if (refuseLast !== null && offset + chunk.length === size) {
        return json({ error: refuseLast }, 400);
      }
      const next = new Uint8Array(bytes.length + chunk.length);
      next.set(bytes);
      next.set(chunk, bytes.length);
      bytes = next;
      if (drop.includes(puts)) {
        // the server took the chunk, but its answer never arrived
        throw new TypeError('Failed to fetch');
      }
      if (bytes.length === size) {
        return json({ image: finishedImage });
      }
      return json(upload());
    },
  };
  return { transport, held: () => bytes, offsets, down };
};

const fileOf = (size: number): File => {
  const content = new Uint8Array(size);
  for (let at = 0; at < size; at += 1) {
    content[at] = (at * 31) % 251;
  }
  return new File([content], 'board.png', { type: 'image/png' });
};

const run = async (
  hub: ReturnType<typeof fakeHub>,
  file: File,
  uploadId: string | null = null,
): Promise<Array<UploadEvent>> => {
  const events: Array<UploadEvent> = [];
  await runUpload({
    transport: hub.transport,
    sessionId: 's',
    file,
    uploadId,
    emit: (event) => events.push(event),
    signal: new AbortController().signal,
    pause: async () => undefined,
  });
  return events;
};

// Bug: a chunk is sent twice, skipped or sent at the wrong offset, so the server assembles a different
// file than the one picked; or the last chunk's image never reaches the chip. Tier: High (data integrity
// of untrusted bytes over a resumable protocol).
test('an image goes up in chunks at their offsets, and the server ends with the same bytes', async () => {
  const file = fileOf(UPLOAD_CHUNK_BYTES * 2 + 100);
  const hub = fakeHub({});
  const events = await run(hub, file);
  expect(hub.offsets).toEqual([0, UPLOAD_CHUNK_BYTES, UPLOAD_CHUNK_BYTES * 2]);
  expect(hub.held()).toEqual(new Uint8Array(await file.arrayBuffer()));
  expect(events.at(-1)).toEqual({ type: 'finished', image: finishedImage });
});

test('High: an answer whose image breaks the shared schema is never taken as a finished upload, which would send an image the chat cannot show', async () => {
  const hub = fakeHub({});
  const transport: Transport = {
    ...hub.transport,
    fetch: async (input, init) =>
      init?.method === 'PUT'
        ? new Response(JSON.stringify({ image: { id: 'image-1' } }), { status: 200 })
        : hub.transport.fetch(input, init),
  };
  const events = await run({ ...hub, transport }, fileOf(100));
  expect(events.map((event) => event.type)).not.toContain('finished');
  expect(events.at(-1)?.type).toBe('broke');
});

// Bug: after a dropped answer the client restarts from byte 0, or resends the chunk the server already
// took and is refused forever, instead of asking where the server is and carrying on. Tier: High (resume).
test('a chunk whose answer is lost resumes from what the server holds', async () => {
  const file = fileOf(UPLOAD_CHUNK_BYTES * 2 + 100);
  const hub = fakeHub({ drop: [1] });
  const events = await run(hub, file);
  expect(hub.offsets).toEqual([0, UPLOAD_CHUNK_BYTES, UPLOAD_CHUNK_BYTES * 2]);
  expect(hub.held()).toEqual(new Uint8Array(await file.arrayBuffer()));
  expect(events).toContainEqual({ type: 'synced', received: UPLOAD_CHUNK_BYTES });
  expect(events.at(-1)?.type).toBe('finished');
});

// Bug: a 409 is treated as a failure, or its offset is ignored and the client keeps sending from its own.
// Tier: High (resume).
test('a 409 moves the client to the server’s offset', async () => {
  const file = fileOf(UPLOAD_CHUNK_BYTES + 10);
  // the hub holds the first chunk already, as after a lost answer the client never learned of
  const held = fakeHub({ heldAlready: UPLOAD_CHUNK_BYTES });
  const events = await run(held, file);
  expect(held.offsets).toEqual([0, UPLOAD_CHUNK_BYTES]);
  expect(events).toContainEqual({ type: 'synced', received: UPLOAD_CHUNK_BYTES });
  expect(events.at(-1)?.type).toBe('finished');
});

// Bug: a connection down for good spins forever, or reports a failure with nothing to resume from, so
// Retry starts the image again. Tier: High (resume).
test('an upload that keeps breaking stops with where it got to, and Retry carries on from there', async () => {
  const file = fileOf(UPLOAD_CHUNK_BYTES * 2 + 100);
  const hub = fakeHub({});
  const events: Array<UploadEvent> = [];
  await runUpload({
    transport: hub.transport,
    sessionId: 's',
    file,
    uploadId: null,
    emit: (event) => {
      events.push(event);
      // the network goes once the first chunk is in
      hub.down.value ||= event.type === 'chunk';
    },
    signal: new AbortController().signal,
    pause: async () => undefined,
  });
  expect(events.at(-1)).toEqual({
    type: 'broke',
    message: 'Upload stopped at 49%.',
  });
  hub.down.value = false;
  const retried = await run(hub, file, uploadId);
  expect(retried[0]).toEqual({ type: 'started', uploadId, received: UPLOAD_CHUNK_BYTES });
  expect(hub.offsets).toEqual([0, UPLOAD_CHUNK_BYTES, UPLOAD_CHUNK_BYTES * 2]);
  expect(hub.held()).toEqual(new Uint8Array(await file.arrayBuffer()));
  expect(retried.at(-1)?.type).toBe('finished');
});

// Bug: the answer to the last chunk is lost after the hub finished the image, and the client, asking where
// to resume, never learns the image exists, so the chip breaks on a finished upload. Tier: High (resume).
test('a lost answer to the last chunk is recovered from the finished upload', async () => {
  const file = fileOf(UPLOAD_CHUNK_BYTES + 10);
  const hub = fakeHub({ drop: [2] });
  const events = await run(hub, file);
  expect(hub.offsets).toEqual([0, UPLOAD_CHUNK_BYTES]);
  expect(events.at(-1)).toEqual({ type: 'finished', image: finishedImage });
});

// Bug: the hub's refusal (a type it will not take) shows as a retryable failure, or not at all. Tier: High
// (untrusted input).
test('a refusal ends the upload with the hub’s sentence', async () => {
  const hub = fakeHub({ refuse: 'Only PNG, JPEG, GIF and WebP images can be attached.' });
  expect(await run(hub, fileOf(10))).toEqual([
    { type: 'refused', reason: 'Only PNG, JPEG, GIF and WebP images can be attached.' },
  ]);
});

// Bug: the hub refuses the image on its last chunk (its bytes do not decode), and the chip stays
// "uploading" or turns retryable, so Send waits forever for an image that will never come. Tier: High
// (untrusted input; the send gate).
test('a refusal on the last chunk ends the upload as refused', async () => {
  const hub = fakeHub({ refuseLast: 'This image could not be read.' });
  const events = await run(hub, fileOf(UPLOAD_CHUNK_BYTES + 10));
  expect(events.at(-1)).toEqual({ type: 'refused', reason: 'This image could not be read.' });
});

// Bug: a chunk the hub turns away as too large (413) is retried forever or offered for Retry, though
// sending it again can never work. Tier: High (untrusted input).
test('a 413 refuses the upload', async () => {
  const hub = fakeHub({ chunkStatus: 413 });
  const events = await run(hub, fileOf(10));
  expect(events.at(-1)).toEqual({ type: 'refused', reason: 'That chunk is too large.' });
});

// Bug: an upload refused because the sign-in ended leaves the page signed in as far as it knows, so
// every later request fails the same way. Tier: High (authn).
test('a 401 tells the page its sign-in has ended', async () => {
  const hub = fakeHub({ refuse: 'Sign in again.', refuseStatus: 401 });
  let lost = 0;
  const events: Array<UploadEvent> = [];
  await runUpload({
    transport: { ...hub.transport, onSessionLost: () => (lost += 1) },
    sessionId: 's',
    file: fileOf(10),
    uploadId: null,
    emit: (event) => events.push(event),
    signal: new AbortController().signal,
    pause: async () => undefined,
  });
  expect(lost).toBe(1);
  expect(events).toEqual([{ type: 'refused', reason: 'Sign in again.' }]);
});

// Bug: removing an image mid-upload reports it broken (or throws) after it is gone, or keeps sending its
// chunks. Tier: High (state machine; the remove path).
test('an abort stops the upload without a word', async () => {
  const hub = fakeHub({});
  const controller = new AbortController();
  const events: Array<UploadEvent> = [];
  await runUpload({
    transport: hub.transport,
    sessionId: 's',
    file: fileOf(UPLOAD_CHUNK_BYTES * 3),
    uploadId: null,
    emit: (event) => {
      events.push(event);
      if (event.type === 'chunk') {
        controller.abort();
      }
    },
    signal: controller.signal,
    pause: async () => undefined,
  });
  expect(events.map((event) => event.type)).toEqual(['started', 'chunk']);
  expect(hub.offsets).toEqual([0]);
});
