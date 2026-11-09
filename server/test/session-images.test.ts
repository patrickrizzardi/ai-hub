import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import type { SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk';
import { QueryTypes } from 'sequelize';
import * as v from 'valibot';
import { SessionImageListSchema, SessionImageSchema } from '../../shared/validation/SessionImage';
import { TranscriptSchema } from '../../shared/validation/Transcript';
import type { SessionEvent } from '../../shared/validation/SessionEvent';
import type { startTurn, TurnPrompt } from '../modules/claude/execute';
import { startHarness, TEST_ORIGIN } from './harness';
import type { Harness } from './harness';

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

// --- the stub runner: records each turn's prompt and the messages sent into it, ends at once

const prompts: Array<TurnPrompt> = [];
const stubRunner: typeof startTurn = (prompt, session, _options, { emit }) => {
  prompts.push(prompt);
  const done = (async () => {
    await Bun.sleep(5);
    const end: SessionEvent = {
      type: 'turnEnd',
      resultUuid: crypto.randomUUID(),
      isError: false,
      cancelled: false,
      terminalReason: null,
      undelivered: [],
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
      cancelled: false,
      terminalReason: null,
      turnUsd: 0,
      totalUsd: 0,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      durationMs: 0,
      stalled: false,
      contextUsed: 10,
      contextMax: 200_000,
      undelivered: [],
      systemPrompt: [],
      contextNudgeTokens: 0,
      contextNudged: false,
    };
  })();
  return { send: () => null, cancel: () => undefined, done };
};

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
): Promise<{ status: number; json: { image?: { id: string }; error?: string } }> => {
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
  return last;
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
  // announced and taken, bytes of one type stored as another, or an image that does not decode
  // whole stored (one such block in a session fails every later turn).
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
    const cases: Array<[string, Buffer, string]> = [
      ['jpeg bytes named png', jpeg, 'image/png'],
      ['svg bytes named png', svg, 'image/png'],
      ['a png header over garbage', truncated, 'image/png'],
    ];
    for (const [label, bytes, mime] of cases) {
      const finished = await upload(user, sessionId, bytes, { mime });
      expect({ label, status: finished.status }).toEqual({ label, status: 400 });
      expect(finished.json.image).toBeUndefined();
    }
    const listed = await h.api(user, 'GET', `/api/v1/sessions/${sessionId}/images`);
    expect(listed.json).toEqual({ images: [] });
    // the same JPEG named for what it is is taken
    expect((await upload(user, sessionId, jpeg, { mime: 'image/jpeg' })).status).toBe(200);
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
      expect(prompts[before]).toEqual([
        {
          text: '',
          images: [
            { imageId: two, mime: 'image/png', data: second.toString('base64') },
            { imageId: one, mime: 'image/png', data: first.toString('base64') },
          ],
        },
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
  // Bug caught: a path that climbs out with .., an absolute path outside, a symlink pointing
  // outside (or into another session's folder), /tmp, a directory or a file that is not an image
  // read into the session; or a good file inside, by either form of path, refused.
  test('reads only an image file inside the working directory, symlinks resolved', async () => {
    const { user, sessionId } = await setUp();
    const { shareImage } = await import('../modules/images/share');
    const root = await mkdtemp(join(tmpdir(), 'share-cwd-'));
    const other = await mkdtemp(join(tmpdir(), 'share-other-'));
    const png = noisePng(12);
    await mkdir(join(root, 'shots'));
    await writeFile(join(root, 'shots', 'ok.png'), png);
    await writeFile(join(root, 'notes.txt'), 'not an image');
    await writeFile(join(other, 'secret.png'), png);
    await symlink(join(other, 'secret.png'), join(root, 'out.png'));
    await symlink(join(root, 'shots', 'ok.png'), join(root, 'in.png'));
    await symlink(other, join(root, 'away'));
    const share = async (path: string): Promise<string> =>
      shareImage({ userId: user, sessionId, cwd: root, path }).then(
        (image) => `ok ${image.path}`,
        (error: unknown) => `refused ${(error as Error).message}`,
      );
    const cases: Array<[string, string]> = [
      ['shots/ok.png', 'ok shots/ok.png'],
      [join(root, 'shots', 'ok.png'), 'ok shots/ok.png'],
      ['in.png', 'ok shots/ok.png'],
      ['../' + join(other.split('/').at(-1) ?? '', 'secret.png'), 'refused'],
      [join(other, 'secret.png'), 'refused'],
      ['out.png', 'refused'],
      ['away/secret.png', 'refused'],
      ['shots', 'refused'],
      ['notes.txt', 'refused This file is not a PNG'],
      ['missing.png', 'refused No file at'],
      ['', 'refused'],
    ];
    // each outcome as the start it was expected to have, or whole when it has another
    const outcomes = await Promise.all(
      cases.map(async ([path, expected]) => {
        const outcome = await share(path);
        return [path, outcome.startsWith(expected) ? expected : outcome];
      }),
    );
    expect(outcomes).toEqual(cases);
    const listed = await h.api(user, 'GET', `/api/v1/sessions/${sessionId}/images`);
    expect(listed.json.images).toHaveLength(3);
    expect(listed.json.images[0]).toMatchObject({
      source: 'agent',
      name: 'ok.png',
      messageId: null,
    });
  });
});

describe('the share_image tool', () => {
  // Medium tier (the tool's flow), with its grant. Bug caught: the image's id missing from the
  // result's _meta (a reload then never shows it), no imageAdded before the result, the file read
  // from anywhere but the session's own folder, or the tool still working once it is taken off
  // the agent.
  test("shares a file from the session's folder, reported and marked for the transcript", async () => {
    const user = await h.newUser();
    const accountId = await h.newAccount(user);
    const agentId = await h.newAgent(user, { name: 'Shooter', tools: ['mcp__hub__share_image'] });
    const sessionId = await newSession(user, accountId, agentId);
    const { makeScratch } = await import('../modules/projects/workspace');
    const { imageOps } = await import('../modules/sessions/hubImages');
    const { shareImageTool } = await import('../modules/claude/tools/shareImage');
    const folder = makeScratch(sessionId);
    await writeFile(join(folder, 'shot.png'), noisePng(10));
    const added: Array<string> = [];
    const ops = imageOps({ userId: user, sessionId, agentId }, (image) => {
      added.push(image.id);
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
    const { default: Agent } = await import('../database/models/Agent');
    await Agent.update({ tools: [] }, { where: { id: agentId } });
    const taken = await call('shot.png');
    expect(taken.isError).toBe(true);
    expect(taken.text).toContain('no longer attached');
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
    await sequelize.query(`UPDATE "sessionImages" SET "messageId" = $2 WHERE "id" = $1`, {
      bind: [sentOld, crypto.randomUUID()],
    });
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
