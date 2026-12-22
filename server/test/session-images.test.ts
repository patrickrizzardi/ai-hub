import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import type { SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk';
import { QueryTypes } from 'sequelize';
import * as v from 'valibot';
import { SessionImageListSchema, SessionImageSchema } from '../../shared/validation/SessionImage';
import { TranscriptSchema } from '../../shared/validation/Transcript';
import type { SessionEvent } from '../../shared/validation/SessionEvent';
import type { UUID } from 'node:crypto';
import type { startTurn } from '../modules/claude/execute';
import { createTurnInput, promptOf } from '../modules/claude/turnInput';
import type { Message, TurnPrompt } from '../modules/claude/turnInput';
import { pushStamper } from '../modules/images/send';
import { startHarness, TEST_ORIGIN } from './harness';
import type { Harness } from './harness';
import { storeConversationMarker } from './storingTranscript';

/*
 * A session's images (modules/images/, shared/validation/SessionImage.ts) through the real app, the
 * real media listener and a real database (harness.ts), with the agent runner replaced by a stub
 * that records what each turn was given: no real agent runs.
 *
 * Past the usual count on purpose: the chunked upload (assembly in order, the offset handshake,
 * the type and decode check), the authorization of every route, the claim a send makes, the
 * share tool's path confinement and the sweep are separate High-tier contracts (data integrity,
 * untrusted input, authorization), each tested once at its edges; the transcript's images are one
 * Medium-tier endpoint test.
 */

// --- images made here: a PNG of noise (it does not compress, so its size is chosen), and the same
// pixels as JPEG through Bun.Image

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c % 2 === 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (bytes: Uint8Array): number => {
  let c = 0xffffffff;
  for (const byte of bytes) c = (crcTable[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const pngChunk = (type: string, data: Uint8Array): Buffer => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
};
const noisePng = (side: number): Buffer => {
  const raw = Buffer.alloc((side * 3 + 1) * side);
  for (let at = 0; at < raw.length; at += 65_536) {
    crypto.getRandomValues(raw.subarray(at, Math.min(at + 65_536, raw.length)));
  }
  for (let y = 0; y < side; y += 1) raw[y * (side * 3 + 1)] = 0;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw, { level: 0 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
};
const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

// --- the runner: the hub's own prompt channel (claude/turnInput.ts createTurnInput) with the image
// linking execute.ts pushes through (images/send.ts pushStamper), with no CLI behind it. A turn whose
// message starts with HOLD stays open, taking what is sent into it, until it is cancelled, and then
// lists those messages undelivered, as a stop before the next tool boundary does; any other turn
// ends at once. Each turn's prompt is recorded.

const HOLD = 'HOLD';
const prompts: Array<TurnPrompt> = [];
const stubRunner: typeof startTurn = (prompt, session, _options, { emit, openingId }) => {
  prompts.push(prompt);
  const input = createTurnInput();
  const stamped = pushStamper(session.id, {
    image: (image) => {
      emit({ type: 'imageAdded', image, sessionId: session.id });
    },
    file: (file) => {
      emit({ type: 'fileAdded', file, sessionId: session.id });
    },
  });
  stamped(input.push(prompt, undefined, openingId), prompt);
  const sent: Array<{ id: string; text: Message }> = [];
  const newest = typeof prompt === 'string' ? prompt : prompt.at(-1);
  const holds = typeof newest === 'string' && newest.startsWith(HOLD);
  const released = Promise.withResolvers<boolean>();
  if (!holds) released.resolve(false);
  let finished = false;
  const done = (async () => {
    await Bun.sleep(5);
    const cancelled = await released.promise;
    finished = true;
    input.close();
    const end: SessionEvent = {
      type: 'turnEnd',
      resultUuid: crypto.randomUUID(),
      isError: false,
      cancelled,
      terminalReason: null,
      undelivered: sent.map(({ id }) => id),
      durationMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      sessionId: session.id,
    };
    emit(end);
    return {
      blocks: [],
      resultUuid: end.resultUuid,
      isError: false,
      failure: null,
      cancelled,
      terminalReason: null,
      turnUsd: 0,
      totalUsd: 0,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      durationMs: 0,
      stalled: false,
      contextUsed: 10,
      contextMax: 200_000,
      undelivered: cancelled ? sent : [],
      systemPrompt: [],
      contextNudgeTokens: 0,
      contextNudged: false,
    };
  })();
  const send = (message: Message, given?: UUID): string | null => {
    if (finished) return null;
    const pushed = promptOf(message);
    const id = stamped(input.push(pushed, 'next', given), pushed);
    sent.push({ id, text: message });
    return id;
  };
  return {
    send,
    cancel: () => {
      released.resolve(true);
    },
    done,
  };
};

// A prompt's images without the ids they were linked under: what the agent is sent.
const sentImages = (prompt: TurnPrompt | undefined): Array<unknown> =>
  typeof prompt === 'string' || prompt === undefined
    ? []
    : prompt.flatMap((message) =>
        typeof message === 'string'
          ? []
          : message.images.map(({ imageId, mime, data }) => ({ imageId, mime, data })),
      );

let h: Harness;
let mediaUrl: string;
let closeMedia: () => Promise<void>;

beforeAll(async () => {
  h = await startHarness({ runner: stubRunner });
  const { startMediaListener } = await import('../modules/images/media');
  const media = await startMediaListener(0);
  mediaUrl = `http://127.0.0.1:${media.port}/api/v1/media`;
  closeMedia = media.close;
});

afterAll(async () => {
  await closeMedia();
  await h.stop();
});

// Another session with no project for the user's agent.
const newSession = async (user: number, accountId: number, agentId: number): Promise<string> => {
  const { default: Session } = await import('../database/models/Session');
  const sessionId = crypto.randomUUID();
  await Session.create({
    id: sessionId,
    accountId,
    userId: user,
    agentId,
    projectId: null,
    noProject: true,
    title: 'Pictures',
  });
  await storeConversationMarker(sessionId);
  return sessionId;
};

// A user with an account and an agent, and a session of theirs with no project.
const setUp = async (): Promise<{
  user: number;
  accountId: number;
  agentId: number;
  sessionId: string;
}> => {
  const user = await h.newUser();
  const accountId = await h.newAccount(user);
  const agentId = await h.newAgent(user, { name: 'Helper' });
  return { user, accountId, agentId, sessionId: await newSession(user, accountId, agentId) };
};

const media = async (
  user: number | null,
  method: 'PUT' | 'GET',
  path: string,
  body?: Uint8Array,
  origin: string = TEST_ORIGIN,
): Promise<Response> =>
  fetch(`${mediaUrl}${path}`, {
    method,
    headers: {
      ...(user === null ? {} : { 'x-test-user': String(user) }),
      origin,
      'content-type': 'application/octet-stream',
    },
    ...(body === undefined ? {} : { body }),
  });

// Uploads the bytes in chunks of `size` (512 KiB unless given); answers the last chunk's body.
const upload = async (
  user: number,
  sessionId: string,
  bytes: Buffer,
  { mime = 'image/png', size = 512 * 1024 }: { mime?: string; size?: number } = {},
): Promise<{ status: number; id: string; json: { image?: { id: string }; error?: string } }> => {
  const started = await h.api(user, 'POST', `/api/v1/sessions/${sessionId}/uploads`, {
    name: 'shot.png',
    mime,
    bytes: bytes.length,
  });
  expect(started.status).toBe(201);
  const id = started.json.upload.id as string;
  let last = { status: 0, json: {} };
  for (let offset = 0; offset < bytes.length; offset += size) {
    const answer = await media(
      user,
      'PUT',
      `/uploads/${id}/chunk?offset=${offset}`,
      bytes.subarray(offset, offset + size),
    );
    last = { status: answer.status, json: (await answer.json()) as object };
  }
  return { ...last, id };
};

describe('a chunked upload', () => {
  // High tier (data integrity). Bug caught: chunks joined out of order or one dropped (a
  // different image is stored), the bytes mangled on their way in or out (the framework's
  // text decoding), the type served from what a request named instead of the bytes, the security
  // headers missing (an image opened as a page could run), or a client that lost the last answer
  // never learning its upload finished.
  test('joins its chunks in order into the exact bytes, served with the image headers', async () => {
    const { user, sessionId } = await setUp();
    const png = noisePng(640);
    expect(png.length).toBeGreaterThan(2 * 512 * 1024);
    const started = await h.api(user, 'POST', `/api/v1/sessions/${sessionId}/uploads`, {
      name: 'shot.png',
      mime: 'image/png',
      bytes: png.length,
    });
    const id = started.json.upload.id as string;
    expect(started.json.upload).toEqual({ id, received: 0, bytes: png.length });
    const chunk = 512 * 1024;
    const first = await media(user, 'PUT', `/uploads/${id}/chunk?offset=0`, png.subarray(0, chunk));
    expect(await first.json()).toEqual({ upload: { id, received: chunk, bytes: png.length } });
    const second = await media(
      user,
      'PUT',
      `/uploads/${id}/chunk?offset=${chunk}`,
      png.subarray(chunk, 2 * chunk),
    );
    expect(second.status).toBe(200);
    const last = await media(
      user,
      'PUT',
      `/uploads/${id}/chunk?offset=${2 * chunk}`,
      png.subarray(2 * chunk),
    );
    const { image } = (await last.json()) as { image: unknown };
    const stored = v.parse(SessionImageSchema, image);
    expect(stored).toMatchObject({
      sessionId,
      source: 'user',
      mime: 'image/png',
      bytes: png.length,
      width: 640,
      height: 640,
      path: null,
      messageId: null,
    });
    const served = await media(user, 'GET', `/images/${stored.id}`);
    expect(served.status).toBe(200);
    expect(sha(new Uint8Array(await served.arrayBuffer()))).toBe(sha(png));
    expect(served.headers.get('content-type')).toBe('image/png');
    expect(served.headers.get('x-content-type-options')).toBe('nosniff');
    expect(served.headers.get('content-security-policy')).toBe("default-src 'none'");
    expect(served.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    // the last answer lost: asking, or sending the chunk again, answers the image
    const asked = await h.api(user, 'GET', `/api/v1/uploads/${id}`);
    expect(asked.json).toEqual({ image: stored });
    const again = await media(user, 'PUT', `/uploads/${id}/chunk?offset=0`, png.subarray(0, 10));
    expect(await again.json()).toEqual({ image: stored });
  });

  // High tier (data integrity, untrusted input). Bug caught: a chunk sent twice stored twice (the
  // image shifts by a chunk), a chunk past the announced size or over the cap taken, or a refusal
  // that does not say where the upload is, so the client cannot resume.
  test('takes a chunk only at the offset it is at, within the size and the cap', async () => {
    const { user, sessionId } = await setUp();
    const png = noisePng(64);
    const started = await h.api(user, 'POST', `/api/v1/sessions/${sessionId}/uploads`, {
      name: 'a.png',
      mime: 'image/png',
      bytes: png.length,
    });
    const id = started.json.upload.id as string;
    const half = Math.floor(png.length / 2);
    expect(
      (await media(user, 'PUT', `/uploads/${id}/chunk?offset=0`, png.subarray(0, half))).status,
    ).toBe(200);
    const repeat = await media(user, 'PUT', `/uploads/${id}/chunk?offset=0`, png.subarray(0, half));
    expect(repeat.status).toBe(409);
    expect(await repeat.json()).toEqual({ upload: { id, received: half, bytes: png.length } });
    const past = await media(
      user,
      'PUT',
      `/uploads/${id}/chunk?offset=${half}`,
      Buffer.concat([png.subarray(half), Buffer.alloc(1)]),
    );
    expect(past.status).toBe(400);
    const tooBig = await media(
      user,
      'PUT',
      `/uploads/${id}/chunk?offset=${half}`,
      Buffer.alloc(512 * 1024 + 1),
    );
    expect(tooBig.status).toBe(413);
    const noOffset = await media(user, 'PUT', `/uploads/${id}/chunk`, png.subarray(half));
    expect(noOffset.status).toBe(400);
    expect((await h.api(user, 'GET', `/api/v1/uploads/${id}`)).json).toEqual({
      upload: { id, received: half, bytes: png.length },
    });
  });

  // High tier (untrusted input). Bug caught: an SVG or other type taken, an image over 10 MB
  // announced and taken, bytes of one type stored as another, an image that does not decode whole
  // stored (one such block in a session fails every later turn), a small file whose header claims
  // over 50 megapixels decoded, a refused upload left behind, or a GIF or WebP refused.
  test('refuses what is not a PNG, JPEG, GIF or WebP image that decodes whole', async () => {
    const { user, sessionId } = await setUp();
    const announce = async (
      mime: string,
      bytes: number,
    ): Promise<{ status: number; error: string }> => {
      const answer = await h.api(user, 'POST', `/api/v1/sessions/${sessionId}/uploads`, {
        name: 'x',
        mime,
        bytes,
      });
      return { status: answer.status, error: answer.json.error as string };
    };
    expect(await announce('image/svg+xml', 100)).toEqual({
      status: 400,
      error: 'Only PNG, JPEG, GIF and WebP images can be attached.',
    });
    expect(await announce('image/png', 10 * 1024 * 1024 + 1)).toEqual({
      status: 400,
      error: 'An image can be at most 10 MB.',
    });
    const png = noisePng(32);
    const jpeg = Buffer.from(await new Bun.Image(png).jpeg().bytes());
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>');
    const truncated = Buffer.concat([png.subarray(0, 60), Buffer.alloc(2000, 7)]);
    // a valid PNG whose header claims 8000 x 8000 (64 MP) over a few hundred bytes
    const header = Buffer.alloc(13);
    header.writeUInt32BE(8000, 0);
    header.writeUInt32BE(8000, 4);
    header[8] = 8;
    header[9] = 2;
    const huge = Buffer.concat([
      png.subarray(0, 8),
      pngChunk('IHDR', header),
      pngChunk('IDAT', deflateSync(Buffer.alloc(100))),
      pngChunk('IEND', Buffer.alloc(0)),
    ]);
    const cases: Array<[string, Buffer, string, string]> = [
      ['jpeg bytes named png', jpeg, 'image/png', 'This file is not the PNG image'],
      ['svg bytes named png', svg, 'image/png', 'This file is not a PNG, JPEG, GIF or WebP'],
      ['a png header over garbage', truncated, 'image/png', 'This image is damaged'],
      ['a 64 MP header', huge, 'image/png', 'This image has too many pixels'],
    ];
    for (const [label, bytes, mime, refusal] of cases) {
      const finished = await upload(user, sessionId, bytes, { mime });
      expect({ label, status: finished.status, refused: finished.json.error }).toEqual({
        label,
        status: 400,
        refused: expect.stringContaining(refusal) as unknown as string,
      });
      // the refused upload is gone with its chunks
      expect((await h.api(user, 'GET', `/api/v1/uploads/${finished.id}`)).status).toBe(404);
    }
    const listed = await h.api(user, 'GET', `/api/v1/sessions/${sessionId}/images`);
    expect(listed.json).toEqual({ images: [] });
    // each type named for what it is is taken
    const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');
    const webp = Buffer.from(await new Bun.Image(png).webp().bytes());
    for (const [bytes, mime] of [
      [jpeg, 'image/jpeg'],
      [gif, 'image/gif'],
      [webp, 'image/webp'],
    ] as const) {
      const taken = await upload(user, sessionId, bytes, { mime });
      expect({ mime, status: taken.status }).toEqual({ mime, status: 200 });
    }
  });

  // High tier (untrusted input). Bug caught: a body sent with no Content-Length (chunked) read
  // whole however large, past the 512 KiB cap the declared length is checked against.
  test('refuses a chunk with no length that runs past the cap', async () => {
    const { user, sessionId } = await setUp();
    const started = await h.api(user, 'POST', `/api/v1/sessions/${sessionId}/uploads`, {
      name: 'a.png',
      mime: 'image/png',
      bytes: 1024 * 1024,
    });
    const id = started.json.upload.id as string;
    const part = new Uint8Array(64 * 1024);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        if (sent >= 9) {
          controller.close();
          return;
        }
        sent += 1;
        controller.enqueue(part);
      },
    });
    const answer = await fetch(`${mediaUrl}/uploads/${id}/chunk?offset=0`, {
      method: 'PUT',
      headers: { 'x-test-user': String(user), origin: TEST_ORIGIN },
      body,
      duplex: 'half',
    } as RequestInit);
    expect(answer.status).toBe(413);
    expect((await h.api(user, 'GET', `/api/v1/uploads/${id}`)).json.upload.received).toBe(0);
  });

  // High tier (data integrity: storage a user could fill). Bug caught: a client, or a script,
  // starting uploads without end and none ever finishing.
  test('takes at most 16 unfinished uploads per user', async () => {
    const { user, sessionId } = await setUp();
    const start = async (): Promise<{ status: number; json: { error?: string } }> =>
      h.api(user, 'POST', `/api/v1/sessions/${sessionId}/uploads`, {
        name: 'a.png',
        mime: 'image/png',
        bytes: 100,
      });
    const first = await Promise.all(Array.from({ length: 16 }, start));
    expect(first.map(({ status }) => status)).toEqual(Array(16).fill(201));
    const over = await start();
    expect(over.status).toBe(409);
    expect(over.json.error).toContain('16 images still uploading');
  });
});

describe("one user's images, reached by another", () => {
  // High tier (authorization), the cross-user negative for uploads and images, and the media
  // listener's own sign-in and origin checks. Bug caught: any route that lets B start an upload in
  // A's session, read where A's upload is, write into it, read A's image or list, or delete it; a
  // media request with no sign-in served; a chunk written from another site's page.
  test('answers 404 for every one of them, 401 unsigned and 403 from a foreign origin', async () => {
    const a = await setUp();
    const b = await setUp();
    const png = noisePng(16);
    const started = await h.api(a.user, 'POST', `/api/v1/sessions/${a.sessionId}/uploads`, {
      name: 'a.png',
      mime: 'image/png',
      bytes: png.length,
    });
    const uploadId = started.json.upload.id as string;
    const done = await upload(a.user, a.sessionId, png);
    const imageId = done.json.image?.id ?? '';
    const asB = async (method: string, path: string, body?: unknown): Promise<number> =>
      (await h.api(b.user, method, path, body)).status;
    expect(
      await asB('POST', `/api/v1/sessions/${a.sessionId}/uploads`, {
        name: 'b.png',
        mime: 'image/png',
        bytes: 10,
      }),
    ).toBe(404);
    expect(await asB('GET', `/api/v1/uploads/${uploadId}`)).toBe(404);
    expect(await asB('DELETE', `/api/v1/uploads/${uploadId}`)).toBe(404);
    expect(await asB('DELETE', `/api/v1/images/${imageId}`)).toBe(404);
    expect(await asB('GET', `/api/v1/sessions/${a.sessionId}/images`)).toBe(404);
    expect((await media(b.user, 'PUT', `/uploads/${uploadId}/chunk?offset=0`, png)).status).toBe(
      404,
    );
    expect((await media(b.user, 'GET', `/images/${imageId}`)).status).toBe(404);
    expect((await media(null, 'GET', `/images/${imageId}`)).status).toBe(401);
    const foreign = await media(
      a.user,
      'PUT',
      `/uploads/${uploadId}/chunk?offset=0`,
      png,
      'http://evil.test',
    );
    expect(foreign.status).toBe(403);
    // A's own still work
    expect((await media(a.user, 'GET', `/images/${imageId}`)).status).toBe(200);
  });
});

describe('the media listener limits', () => {
  // High tier (abuse of a route outside the framework's rate limiter). Bug caught: the per-user
  // limit never applied, so one user's script floods the hub with chunk writes or image reads.
  test("answers 429 past a user's requests a minute, each kind counted apart", async () => {
    const { user } = await setUp();
    const other = await setUp();
    const { createMediaListener } = await import('../modules/images/media');
    const server = createMediaListener({
      clientOrigins: [TEST_ORIGIN],
      perMinute: { puts: 1, gets: 2 },
    });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address() as { port: number };
    try {
      const get = async (who: number): Promise<number> =>
        (
          await fetch(`http://127.0.0.1:${port}/api/v1/media/images/${crypto.randomUUID()}`, {
            headers: { 'x-test-user': String(who) },
          })
        ).status;
      const put = async (who: number): Promise<number> =>
        (
          await fetch(
            `http://127.0.0.1:${port}/api/v1/media/uploads/${crypto.randomUUID()}/chunk?offset=0`,
            {
              method: 'PUT',
              headers: { 'x-test-user': String(who), origin: TEST_ORIGIN },
              body: new Uint8Array(1),
            },
          )
        ).status;
      expect([await get(user), await get(user), await get(user)]).toEqual([404, 404, 429]);
      expect([await put(user), await put(user)]).toEqual([404, 429]);
      expect(await get(other.user)).toBe(404);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});

describe('a message with images', () => {
  // High tier (data integrity) with the Medium-tier send flow. Bug caught: an image sent without
  // reaching the agent's prompt as its base64 bytes in order, an images-only message refused or
  // not answered `sent`, the image's messageId not the id the sender is told (the client pairs
  // them), no imageAdded, one image taken by two messages, another session's image taken, an image
  // deleted once in the conversation, or an unsent one listed in the gallery.
  test('carries the images to the agent once, under the id the sender is told', async () => {
    const { user, accountId, agentId, sessionId } = await setUp();
    const first = noisePng(24);
    const second = noisePng(20);
    const one = (await upload(user, sessionId, first)).json.image?.id ?? '';
    const two = (await upload(user, sessionId, second)).json.image?.id ?? '';
    const unsent = (await upload(user, sessionId, noisePng(8))).json.image?.id ?? '';
    const elsewhere = await newSession(user, accountId, agentId);
    const theirs = (await upload(user, elsewhere, noisePng(8))).json.image?.id ?? '';
    const socket = h.connect(user);
    await socket.opened;
    try {
      const before = prompts.length;
      socket.send({ type: 'send', sessionId, text: '', imageIds: [two, one] });
      const sent = await socket.next((m) => m.type === 'sent');
      const added = await socket.next((m) => m.type === 'imageAdded' && m.image.id === one);
      expect(added.image.messageId).toBe(sent.id);
      await socket.next((m) => m.type === 'turnEnd');
      expect(prompts.length).toBe(before + 1);
      expect(sentImages(prompts[before])).toEqual([
        { imageId: two, mime: 'image/png', data: second.toString('base64') },
        { imageId: one, mime: 'image/png', data: first.toString('base64') },
      ]);
      // taken already, or another session's: the whole send is refused, and nothing is taken
      for (const imageIds of [
        [unsent, one],
        [unsent, theirs],
      ]) {
        const errors = socket.received.filter((m) => m.type === 'error').length;
        socket.send({ type: 'send', sessionId, text: 'again', imageIds });
        await socket.next(
          (m) =>
            m.type === 'error' && socket.received.filter((e) => e.type === 'error').length > errors,
        );
      }
      expect(socket.received.filter((m) => m.type === 'error').map((m) => m.message)).toEqual([
        expect.stringContaining('not an upload of this session waiting to be sent'),
        expect.stringContaining('not an upload of this session waiting to be sent'),
      ]);
      expect(prompts.length).toBe(before + 1);
    } finally {
      await socket.close();
    }
    expect((await h.api(user, 'DELETE', `/api/v1/images/${one}`)).status).toBe(409);
    const listed = v.parse(
      SessionImageListSchema,
      (await h.api(user, 'GET', `/api/v1/sessions/${sessionId}/images`)).json,
    );
    expect(listed.images.map((image) => image.id).sort()).toEqual([one, two].sort());
    expect(listed.images.every((image) => image.messageId !== null)).toBe(true);
    expect((await h.api(user, 'DELETE', `/api/v1/images/${unsent}`)).status).toBe(204);
  });
});

describe('a message with images, carried', () => {
  // High tier (data integrity), through dispatch, turns.ts and the interrupt's carry with the hub's
  // own prompt channel and image linking (the CLI alone replaced). Bug caught: an interrupt that
  // carries an earlier message's images with its own leaves them under two message ids, or with
  // clashing positions (a reload then interleaves them or drops one), or the agent not getting
  // every image in the order sent.
  test("links every carried image to the new turn's first message, in order", async () => {
    const { user, sessionId } = await setUp();
    const { sequelize } = await import('../database/models');
    const [a = '', b = '', c = ''] = await Promise.all(
      [noisePng(8), noisePng(9), noisePng(10)].map(
        async (png) => (await upload(user, sessionId, png)).json.image?.id ?? '',
      ),
    );
    const socket = h.connect(user);
    await socket.opened;
    try {
      const sentIds = async (frame: object): Promise<string> => {
        const prior = socket.received.length;
        socket.send({ type: 'send', sessionId, ...frame });
        const sent = await socket.next(
          (m) => m.type === 'sent' && socket.received.indexOf(m) >= prior,
        );
        return sent.id as string;
      };
      await sentIds({ text: `${HOLD} the first turn` });
      await sentIds({ text: 'look', imageIds: [a, b] });
      const before = prompts.length;
      const opening = await sentIds({ text: 'and this', imageIds: [c], interrupt: true });
      const linked = async (): Promise<
        Array<{ id: string; messageId: string; position: number }>
      > =>
        sequelize.query(
          `SELECT "id", "messageId", "position" FROM "sessionImages" WHERE "id" IN ($1, $2, $3)
           ORDER BY "position"`,
          { bind: [a, b, c], type: QueryTypes.SELECT },
        );
      for (let wait = 0; wait < 40; wait += 1) {
        const rows = await linked();
        if (rows.every((row) => row.messageId === opening) && rows[2]?.position === 2) break;
        await Bun.sleep(10);
      }
      expect(await linked()).toEqual([
        { id: a, messageId: opening, position: 0 },
        { id: b, messageId: opening, position: 1 },
        { id: c, messageId: opening, position: 2 },
      ]);
      expect(
        sentImages(prompts[before]).map((image) => (image as { imageId: string }).imageId),
      ).toEqual([a, b, c]);
    } finally {
      await socket.close();
    }
  });

  // High tier (untrusted input), the socket schema. Bug caught: a ninth image taken on one message,
  // or one image named twice (a message that shows it twice, or a claim that miscounts).
  test('refuses a ninth image and an image named twice', async () => {
    const { user, sessionId } = await setUp();
    const socket = h.connect(user);
    await socket.opened;
    try {
      const ids = Array.from({ length: 9 }, () => crypto.randomUUID());
      for (const imageIds of [ids, [ids[0], ids[0]]]) {
        const errors = socket.received.filter((m) => m.type === 'error').length;
        socket.send({ type: 'send', sessionId, text: 'x', imageIds });
        await socket.next(
          (m) =>
            m.type === 'error' && socket.received.filter((e) => e.type === 'error').length > errors,
        );
      }
      expect(socket.received.filter((m) => m.type === 'error').map((m) => m.message)).toEqual([
        'Invalid message',
        'Invalid message',
      ]);
      expect(socket.received.some((m) => m.type === 'sent')).toBe(false);
    } finally {
      await socket.close();
    }
  });

  // High tier (data integrity). Bug caught: a send that fails before its message is handed over
  // keeping its images (they could never be sent or deleted again), or one that fails after
  // handing it over giving them back while the agent has them.
  test('gives the images back when the send fails before its hand-over, and only then', async () => {
    const { user, sessionId } = await setUp();
    const { handOverWithAttachments } = await import('../modules/images/send');
    const { sequelize } = await import('../database/models');
    const image = (await upload(user, sessionId, noisePng(8))).json.image?.id ?? '';
    const messageOf = async (): Promise<string | null> => {
      const [row] = await sequelize.query<{ messageId: string | null }>(
        `SELECT "messageId" FROM "sessionImages" WHERE "id" = $1`,
        { bind: [image], type: QueryTypes.SELECT },
      );
      return row?.messageId ?? null;
    };
    const noEvents = { image: () => {}, file: () => {} };
    const failing = handOverWithAttachments(
      { userId: user, sessionId, imageIds: [image], fileIds: [] },
      noEvents,
      async () => Promise.reject(new Error('the hand-over failed')),
    );
    expect(failing).rejects.toThrow('the hand-over failed');
    await failing.catch(() => undefined);
    expect(await messageOf()).toBeNull();
    const told = crypto.randomUUID();
    const late = handOverWithAttachments(
      { userId: user, sessionId, imageIds: [image], fileIds: [] },
      noEvents,
      async (_claimed, tell) => {
        tell(told);
        return Promise.reject(new Error('failed after'));
      },
    );
    await late.catch(() => undefined);
    for (let wait = 0; wait < 40 && (await messageOf()) !== told; wait += 1) await Bun.sleep(10);
    expect(await messageOf()).toBe(told);
  });
});

describe("a session's transcript with images", () => {
  // Medium tier (an endpoint). Bug caught: a message of images alone missing from a reload, a
  // message's images not on it or out of the order they were attached, an agent's shared image
  // not right after the result of the call that shared it, an entry renumbered by the images, or
  // image bytes copied into the answer.
  test('puts the images on their messages and an agent image under its call', async () => {
    const { user, sessionId } = await setUp();
    const { sessionStore } = await import('../modules/claude/sessionStore');
    const { storeAgentImage } = await import('../modules/images/store');
    const { sequelize } = await import('../database/models');
    const png = noisePng(8);
    const ids = await Promise.all(
      ['a.png', 'b.png', 'c.png'].map(async (name) => {
        const done = await upload(user, sessionId, png);
        await sequelize.query(`UPDATE "sessionImages" SET "name" = $2 WHERE "id" = $1`, {
          bind: [done.json.image?.id, name],
        });
        return done.json.image?.id ?? '';
      }),
    );
    const [a, b, c] = ids;
    const withText = crypto.randomUUID();
    const alone = crypto.randomUUID();
    const place = async (messageId: string, imageIds: Array<string | undefined>): Promise<void> => {
      await Promise.all(
        imageIds.map(async (id, position) =>
          sequelize.query(
            `UPDATE "sessionImages" SET "messageId" = $2, "position" = $3 WHERE "id" = $1`,
            { bind: [id, messageId, position] },
          ),
        ),
      );
    };
    await place(withText, [b, a]);
    await place(alone, [c]);
    const shared = await storeAgentImage({
      sessionId,
      userId: user,
      name: 'shot.png',
      path: 'shots/shot.png',
      mime: 'image/png',
      width: 8,
      height: 8,
      data: png,
    });
    const block = {
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') },
    };
    const at = (second: number): string => `2026-11-09T06:00:0${second}.000Z`;
    // the shapes a live CLI stored for these messages (checked against the CLI with a mock API)
    const entries: Array<SessionStoreEntry> = [
      {
        type: 'user',
        uuid: withText,
        timestamp: at(1),
        message: { role: 'user', content: [block, block, { type: 'text', text: 'look at these' }] },
      },
      {
        type: 'user',
        uuid: crypto.randomUUID(),
        isMeta: true,
        timestamp: at(1),
        message: { role: 'user', content: [{ type: 'text', text: '[Image: source: /tmp/1.png]' }] },
      },
      {
        type: 'assistant',
        uuid: crypto.randomUUID(),
        timestamp: at(2),
        message: {
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: 't1',
              name: 'mcp__hub__share_image',
              input: { path: 'shots/shot.png' },
            },
          ],
        },
      },
      {
        type: 'user',
        uuid: crypto.randomUUID(),
        timestamp: at(3),
        mcpMeta: { _meta: { 'hub/imageId': shared.id } },
        message: {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'Shared' }] },
          ],
        },
      },
      {
        type: 'attachment',
        uuid: crypto.randomUUID(),
        timestamp: at(4),
        attachment: {
          type: 'queued_command',
          commandMode: 'prompt',
          source_uuid: alone,
          prompt: [block],
        },
      },
      {
        type: 'assistant',
        uuid: crypto.randomUUID(),
        timestamp: at(5),
        message: { role: 'assistant', content: [{ type: 'text', text: 'I see them.' }] },
      },
    ] as unknown as Array<SessionStoreEntry>;
    await sessionStore.append({ projectKey: 'p', sessionId }, entries);
    const answer = await h.api(user, 'GET', `/api/v1/sessions/${sessionId}/messages`);
    expect(answer.status).toBe(200);
    expect(answer.text).not.toContain(png.toString('base64').slice(0, 40));
    const { messages, total } = v.parse(TranscriptSchema, answer.json);
    expect(total).toBe(6);
    expect(
      messages.map((entry) => {
        if (entry.type === 'message') {
          return [entry.index, entry.role, entry.text, entry.images?.map((image) => image.name)];
        }
        if (entry.type === 'image') return [entry.index, 'image', entry.image.id];
        return [entry.index, entry.type];
      }),
    ).toEqual([
      [0, 'user', 'look at these', ['b.png', 'a.png']],
      [1, 'toolUse'],
      [2, 'toolResult'],
      [3, 'image', shared.id],
      [4, 'user', '', ['c.png']],
      [5, 'assistant', 'I see them.', undefined],
    ]);
  });
});

describe('share_image', () => {
  // High tier (untrusted input: the model names the path, and the hub reads files of every user).
  // Bug caught: a path that climbs out with .., an absolute path outside, a sibling folder whose
  // name starts with the working directory's (`<root>-evil`), a symlink pointing outside (or into
  // another session's folder), a climb out of the sandbox /tmp, the /tmp of no running agent, a
  // directory or a file that is not an image read into the session; or a good file refused, by
  // either form of path in the working directory, or in the running agent's /tmp or HOME.
  test('reads only an image file inside the working directory or the run scratch', async () => {
    const { user, sessionId } = await setUp();
    const { shareImage } = await import('../modules/images/share');
    const base = await mkdtemp(join(tmpdir(), 'share-'));
    try {
      const root = join(base, 'cwd');
      const other = join(base, 'other');
      const scratch = join(base, 'scratch');
      const png = noisePng(12);
      for (const folder of [join(root, 'shots'), other, `${root}-evil`, join(scratch, 'tmp')]) {
        await mkdir(folder, { recursive: true });
      }
      await mkdir(join(scratch, 'home', 'pics'), { recursive: true });
      await writeFile(join(root, 'shots', 'ok.png'), png);
      await writeFile(join(root, 'notes.txt'), 'not an image');
      await writeFile(join(other, 'secret.png'), png);
      await writeFile(join(`${root}-evil`, 'x.png'), png);
      await writeFile(join(scratch, 'tmp', 'shot.png'), png);
      await writeFile(join(scratch, 'home', 'pics', 'h.png'), png);
      await writeFile(join(scratch, 'escape.png'), png);
      await symlink(join(other, 'secret.png'), join(root, 'out.png'));
      await symlink(join(root, 'shots', 'ok.png'), join(root, 'in.png'));
      await symlink(other, join(root, 'away'));
      const run = {
        tmp: join(scratch, 'tmp'),
        home: { inside: '/home/agent', outside: join(scratch, 'home') },
      };
      const share = async (path: string, withScratch = true): Promise<string> =>
        shareImage({
          userId: user,
          sessionId,
          cwd: root,
          path,
          ...(withScratch ? { scratch: run } : {}),
        }).then(
          (image) => `ok ${image.path}`,
          (error: unknown) => `refused ${(error as Error).message}`,
        );
      const outside = (path: string): string =>
        `refused ${JSON.stringify(path)} is not inside your working directory`;
      // the run's /tmp and HOME only where a case names them: the test's folders are under the
      // container's /tmp, which inside a sandbox is the run's own
      const inScratch = new Set(['/tmp/shot.png', '/home/agent/pics/h.png', '/tmp/../escape.png']);
      const cases: Array<[string, string]> = [
        ['shots/ok.png', 'ok shots/ok.png'],
        [join(root, 'shots', 'ok.png'), 'ok shots/ok.png'],
        ['in.png', 'ok shots/ok.png'],
        ['/tmp/shot.png', 'ok /tmp/shot.png'],
        ['/home/agent/pics/h.png', 'ok /home/agent/pics/h.png'],
        ['../other/secret.png', outside('../other/secret.png')],
        [join(other, 'secret.png'), outside(join(other, 'secret.png'))],
        [join(`${root}-evil`, 'x.png'), outside(join(`${root}-evil`, 'x.png'))],
        ['out.png', outside('out.png')],
        ['away/secret.png', outside('away/secret.png')],
        ['/tmp/../escape.png', outside('/tmp/../escape.png')],
        ['shots', outside('shots')],
        ['notes.txt', 'refused This file is not a PNG'],
        ['missing.png', 'refused No file at'],
        ['', outside('')],
      ];
      // each outcome as the start it was expected to have, or whole when it has another
      const outcomes = await Promise.all(
        cases.map(async ([path, expected]) => {
          const outcome = await share(path, inScratch.has(path));
          return [path, outcome.startsWith(expected) ? expected : outcome];
        }),
      );
      expect(outcomes).toEqual(cases);
      // with no agent running there is no /tmp to read from
      expect(await share('/tmp/shot.png', false)).toStartWith('refused');
      const listed = await h.api(user, 'GET', `/api/v1/sessions/${sessionId}/images`);
      // the five shares ran at once, so the list's order among them is not the test's to assert
      const images = listed.json.images as Array<{
        source: string;
        name: string;
        messageId: unknown;
      }>;
      expect(
        images
          .map(({ source, name, messageId }) => `${source} ${name} ${String(messageId)}`)
          .sort(),
      ).toEqual(
        ['ok.png', 'ok.png', 'ok.png', 'shot.png', 'h.png']
          .map((name) => `agent ${name} null`)
          .sort(),
      );
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});

describe("share_image from the run's tool-results folder", () => {
  // High tier (untrusted input: the hub reads the file with its own privileges). Bug caught: an
  // image the agent's MCP tool returned, saved by the SDK under its own resume directory's
  // tool-results folder, refused; or another run's resume directory, a symlinked file or folder, a
  // `..` climb, or any other folder of the resume directory read.
  test("reads only the running agent's own tool-results images", async () => {
    const { user, sessionId } = await setUp();
    const { shareImage } = await import('../modules/images/share');
    const base = await mkdtemp(join(tmpdir(), 'share-results-'));
    try {
      const cwd = join(base, 'cwd');
      const resume = join(base, 'claude-resume-own');
      const otherResume = join(base, 'claude-resume-other');
      const png = noisePng(12);
      const results = join(resume, 'projects', 'ws', 'session', 'tool-results');
      const otherResults = join(otherResume, 'projects', 'ws', 'session', 'tool-results');
      for (const folder of [
        cwd,
        results,
        otherResults,
        join(resume, 'projects', 'ws', 'session', 'notes'),
      ]) {
        await mkdir(folder, { recursive: true });
      }
      await writeFile(join(results, 'mcp-blob-1.png'), png);
      await writeFile(join(otherResults, 'mcp-blob-1.png'), png);
      await writeFile(join(resume, 'projects', 'ws', 'session', 'notes', 'n.png'), png);
      await writeFile(join(resume, 'top.png'), png);
      // a folder of the right depth and last name, but not under projects/
      const notProjects = join(resume, 'sessions', 'ws', 'session', 'tool-results');
      await mkdir(notProjects, { recursive: true });
      await writeFile(join(notProjects, 'x.png'), png);
      await symlink(join(otherResults, 'mcp-blob-1.png'), join(results, 'link.png'));
      const linkedFolderTarget = join(base, 'elsewhere');
      await mkdir(linkedFolderTarget);
      await writeFile(join(linkedFolderTarget, 'x.png'), png);
      await mkdir(join(resume, 'projects', 'ws', 'linked'), { recursive: true });
      await symlink(linkedFolderTarget, join(resume, 'projects', 'ws', 'linked', 'tool-results'));
      const run = {
        tmp: join(base, 'scratch', 'tmp'),
        home: { inside: '/home/agent', outside: join(base, 'scratch', 'home') },
        resumeDir: resume,
      };
      const share = (path: string): Promise<string> =>
        shareImage({ userId: user, sessionId, cwd, path, scratch: run }).then(
          (image) => `ok ${image.path}`,
          (error: unknown) => `refused ${(error as Error).message}`,
        );
      const ownImage = join(results, 'mcp-blob-1.png');
      expect(await share(ownImage)).toBe(`ok ${ownImage}`);
      // join() would fold the `..`, so these are written out: each reaches a real image
      const refused = [
        join(otherResults, 'mcp-blob-1.png'),
        join(results, 'link.png'),
        join(resume, 'projects', 'ws', 'linked', 'tool-results', 'x.png'),
        `${results}/../notes/n.png`,
        `${results}/../../../../top.png`,
        // a `..` that lands back inside the folder is refused as text too
        `${results}/../tool-results/mcp-blob-1.png`,
        join(notProjects, 'x.png'),
        join(resume, 'projects', 'ws', 'session', 'notes', 'n.png'),
        join(resume, 'top.png'),
      ];
      for (const path of refused) expect(await share(path)).toStartWith('refused');
      // a run with no resume directory has no such root
      const bare = { tmp: run.tmp, home: run.home };
      expect(
        await shareImage({ userId: user, sessionId, cwd, path: ownImage, scratch: bare }).then(
          () => 'ok',
          () => 'refused',
        ),
      ).toBe('refused');
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});

describe("the run's resume directory in its scratch record", () => {
  // Medium tier (glue that feeds the High-tier confinement above). Bug caught: confinedSpawn not
  // noting the run's CLAUDE_CONFIG_DIR, so share_image never reads tool-results; a run with none
  // given one; an earlier run's exit removing the record a later run of the session noted.
  test("is noted at launch and removed only by its own run's exit", async () => {
    const { confinedSpawn } = await import('../modules/claude/confine');
    const { runScratchOf } = await import('../modules/claude/runScratch');
    const { makeScratch } = await import('../modules/projects/workspace');
    const sessionId = crypto.randomUUID();
    const cwd = makeScratch(sessionId);
    const resumeOf = (): string | undefined => runScratchOf(sessionId)?.resumeDir;
    const resumeDirs = [1, 2].map((n) =>
      join(tmpdir(), `claude-resume-${crypto.randomUUID()}-${n}`),
    );
    await Promise.all(resumeDirs.map(async (dir) => mkdir(dir, { recursive: true })));
    const error = spyOn(console, 'error').mockImplementation(() => undefined);
    const running: Array<{ finish: () => Promise<void> }> = [];
    const launch = (resumeDir: string | undefined): { finish: () => Promise<void> } => {
      const child = confinedSpawn(cwd, { readOnly: true, token: '', sessionId })({
        command: '/usr/bin/cat',
        args: [],
        env: {
          HOME: '/home/agent',
          ...(resumeDir === undefined ? {} : { CLAUDE_CONFIG_DIR: resumeDir }),
        },
        signal: new AbortController().signal,
      });
      const exited = new Promise<void>((resolve) => {
        (child as unknown as NodeJS.EventEmitter).once('exit', () => {
          resolve();
        });
        (child as unknown as NodeJS.EventEmitter).once('error', () => {
          resolve();
        });
      });
      const run = {
        finish: async (): Promise<void> => {
          child.stdin?.end();
          await exited;
        },
      };
      running.push(run);
      return run;
    };
    try {
      const [first, second] = resumeDirs;
      const firstRun = launch(first);
      expect(resumeOf()).toBe(first);
      const secondRun = launch(second);
      expect(resumeOf()).toBe(second);
      await firstRun.finish();
      expect(resumeOf()).toBe(second);
      await secondRun.finish();
      expect(runScratchOf(sessionId)).toBeUndefined();
      const bareRun = launch(undefined);
      expect(runScratchOf(sessionId)).toBeDefined();
      expect(resumeOf()).toBeUndefined();
      await bareRun.finish();
    } finally {
      await Promise.all(running.map((run) => run.finish()));
      error.mockRestore();
      await Promise.all(resumeDirs.map(async (dir) => rm(dir, { recursive: true, force: true })));
    }
  });
});

describe('the share_image tool', () => {
  // Medium tier (the tool's flow), with its grant. Bug caught: the image's id missing from the
  // result's _meta (a reload then never shows it), no imageAdded before the result, the file read
  // from anywhere but the session's own folder, or the call refused for an agent whose tool list
  // names nothing (every agent has the tool; the grant itself is hub-tools.test.ts's).
  test("shares a file from the session's folder, reported and marked for the transcript", async () => {
    const user = await h.newUser();
    const accountId = await h.newAccount(user);
    const agentId = await h.newAgent(user, { name: 'Shooter', tools: [] });
    const sessionId = await newSession(user, accountId, agentId);
    const { makeScratch } = await import('../modules/projects/workspace');
    const { shareOps } = await import('../modules/sessions/hubImages');
    const { shareImageTool } = await import('../modules/claude/tools/shareImage');
    const folder = makeScratch(sessionId);
    await writeFile(join(folder, 'shot.png'), noisePng(10));
    const added: Array<string> = [];
    const ops = shareOps({ userId: user, sessionId, agentId }, (event) => {
      if (event.type === 'imageAdded') added.push(event.image.id);
    });
    const definition = shareImageTool(ops as never);
    const call = async (
      path: string,
    ): Promise<{ text: string; meta: unknown; isError: unknown }> => {
      const result = (await definition.handler({ path }, {})) as {
        content: Array<{ text: string }>;
        _meta?: Record<string, unknown>;
        isError?: boolean;
      };
      return { text: result.content[0]?.text ?? '', meta: result._meta, isError: result.isError };
    };
    const shared = await call('shot.png');
    expect(shared.isError).toBeUndefined();
    expect(shared.meta).toEqual({ 'hub/imageId': added[0] });
    expect(shared.text).toContain(`imageId: ${added[0]}`);
    expect(added).toHaveLength(1);
  });
});

describe('the sweep of abandoned uploads', () => {
  // High tier (data integrity). Bug caught: an upload or unsent image kept for good (storage that
  // only grows), or one still in use (fresh, or in a message) deleted.
  test('deletes uploads and unsent images over a day old, and nothing else', async () => {
    const { user, sessionId } = await setUp();
    const { sweepAbandoned } = await import('../modules/images/store');
    const { sequelize } = await import('../database/models');
    const png = noisePng(8);
    const unsentOld = (await upload(user, sessionId, png)).json.image?.id;
    const sentOld = (await upload(user, sessionId, png)).json.image?.id;
    const unsentNew = (await upload(user, sessionId, png)).json.image?.id;
    const startedOld = await h.api(user, 'POST', `/api/v1/sessions/${sessionId}/uploads`, {
      name: 'x.png',
      mime: 'image/png',
      bytes: 100,
    });
    const startedNew = await h.api(user, 'POST', `/api/v1/sessions/${sessionId}/uploads`, {
      name: 'y.png',
      mime: 'image/png',
      bytes: 100,
    });
    const old = "now() - interval '25 hours'";
    await sequelize.query(
      `UPDATE "sessionImages" SET "createdAt" = ${old} WHERE "id" IN ($1, $2)`,
      { bind: [unsentOld, sentOld] },
    );
    await sequelize.query(
      `UPDATE "sessionImages" SET "messageId" = $2, "position" = 0 WHERE "id" = $1`,
      {
        bind: [sentOld, crypto.randomUUID()],
      },
    );
    await sequelize.query(`UPDATE "imageUploads" SET "createdAt" = ${old} WHERE "id" = $1`, {
      bind: [startedOld.json.upload.id],
    });
    await sweepAbandoned();
    const exists = async (table: string, id: unknown): Promise<boolean> =>
      (
        await sequelize.query(`SELECT 1 FROM "${table}" WHERE "id" = $1`, {
          bind: [id],
          type: QueryTypes.SELECT,
        })
      ).length === 1;
    expect(await exists('sessionImages', unsentOld)).toBe(false);
    expect(await exists('sessionImages', sentOld)).toBe(true);
    expect(await exists('sessionImages', unsentNew)).toBe(true);
    expect(await exists('imageUploads', startedOld.json.upload.id)).toBe(false);
    expect(await exists('imageUploads', startedNew.json.upload.id)).toBe(true);
  });
});
