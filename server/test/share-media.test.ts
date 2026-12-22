import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import type { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { QueryTypes } from 'sequelize';
import * as v from 'valibot';
import { SessionFileSchema } from '../../shared/validation/SessionFile';
import { SHARE_FILE_DESCRIPTION } from '../modules/claude/tools/shareFile';
import { SHARE_IMAGE_DESCRIPTION } from '../modules/claude/tools/shareImage';
import { docxBytes, pdfBytes } from './fileFixtures';
import { startHarness, TEST_ORIGIN } from './harness';
import type { Harness } from './harness';
import { animatedGifBytes, FIFTY_MEBIBYTES, mp4Bytes, webmBytes, zipBytes } from './mediaFixtures';
import { chainOf, settleRuns, stubRunner, textOf, toolsOf } from './turnStub';
import type { Run } from './turnStub';

/*
 * What an agent shares beyond images and documents (card 3516, 3515): an animated GIF, a video, a
 * PDF and a ZIP, through the real hub: the app, the database, the hub tools and the media listener,
 * with only the agent runner replaced by a stub (turnStub.ts). Every file here is untrusted: it is
 * the agent's, opened in the owner's browser, so what is tested is what the server stores it as and
 * how it serves it (its type, whether the browser shows or saves it, and that it never runs in the
 * hub's origin).
 */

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

afterEach(async () => {
  await settleRuns();
});

const sessionOf = async (): Promise<{ user: number; sessionId: string }> => {
  const user = await h.newUser();
  const accountId = await h.newAccount(user);
  const agentId = await h.newAgent(user, { name: 'Maker', tools: [] });
  const { default: Session } = await import('../database/models/Session');
  const sessionId = crypto.randomUUID();
  await Session.create({
    id: sessionId,
    accountId,
    userId: user,
    agentId,
    projectId: null,
    noProject: true,
    title: 'Media',
  });
  return { user, sessionId };
};

const fetchMedia = async (
  user: number,
  route: string,
  headers: Record<string, string> = {},
): Promise<Response> =>
  fetch(`${mediaUrl}/${route}`, {
    headers: { 'x-test-user': String(user), origin: TEST_ORIGIN, ...headers },
  });

const withFolder = async <Result>(work: (folder: string) => Promise<Result>): Promise<Result> => {
  const folder = await mkdtemp(join(tmpdir(), 'share-media-'));
  try {
    return await work(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
};

const HEADS = ['x-content-type-options', 'content-security-policy', 'content-disposition'] as const;

describe('a shared GIF, video, PDF and ZIP are stored and served as what their bytes are', () => {
  // High tier (untrusted input, opened in the owner's browser). Bug caught, one each: a GIF
  // flattened or re-encoded on the way in (it would stop animating); a video or ZIP kept under the
  // type its name or the agent claims, or served inline as a page that runs script in the hub's
  // origin; a ZIP played or a video downloaded by the wrong disposition; a PDF served as an
  // attachment (no preview) or under a sandbox policy (Chrome shows nothing); a file served without
  // nosniff; another user reading it.
  test('keeps a GIF as it is and serves each file with its type and disposition', async () => {
    const { user, sessionId } = await sessionOf();
    const { shareFile } = await import('../modules/files/share');
    const { shareImage } = await import('../modules/images/share');
    await withFolder(async (cwd) => {
      const gif = animatedGifBytes(3);
      const video = mp4Bytes({ format: 'avc1', totalBytes: 5000 });
      const pdf = new Uint8Array(pdfBytes(2));
      const archive = zipBytes();
      await writeFile(join(cwd, 'spinner.gif'), gif);
      await writeFile(join(cwd, 'run.mp4'), video);
      await writeFile(join(cwd, 'review.pdf'), pdf);
      await writeFile(join(cwd, 'fixtures.zip'), archive);
      const image = await shareImage({ userId: user, sessionId, cwd, path: 'spinner.gif' });
      const base = { userId: user, sessionId, cwd };
      const sharedVideo = await shareFile({ ...base, path: 'run.mp4' });
      const sharedPdf = await shareFile({ ...base, path: 'review.pdf' });
      const sharedArchive = await shareFile({ ...base, path: 'fixtures.zip' });

      expect(image).toMatchObject({ mime: 'image/gif', bytes: gif.length, width: 1, height: 1 });
      expect(sharedVideo).toMatchObject({
        kind: 'video',
        mime: 'video/mp4',
        codec: 'h264',
        bytes: video.length,
        pages: null,
        source: 'agent',
      });
      expect(sharedPdf).toMatchObject({
        kind: 'pdf',
        mime: 'application/pdf',
        pages: 2,
        codec: null,
      });
      expect(sharedArchive).toMatchObject({
        kind: 'archive',
        mime: 'application/zip',
        codec: null,
        pages: null,
      });
      for (const file of [sharedVideo, sharedPdf, sharedArchive]) v.parse(SessionFileSchema, file);

      const servedGif = await fetchMedia(user, `images/${image.id}`);
      expect(servedGif.headers.get('content-type')).toBe('image/gif');
      expect(servedGif.headers.get('content-security-policy')).toBe("default-src 'none'");
      expect(new Uint8Array(await servedGif.arrayBuffer())).toEqual(gif);

      const cases = [
        {
          file: sharedVideo,
          bytes: video,
          type: 'video/mp4',
          disposition: "inline; filename*=UTF-8''run.mp4",
          policy: 'sandbox',
        },
        {
          file: sharedPdf,
          bytes: pdf,
          type: 'application/pdf',
          disposition: "inline; filename*=UTF-8''review.pdf",
          policy: null,
        },
        {
          file: sharedArchive,
          bytes: archive,
          type: 'application/zip',
          disposition: "attachment; filename*=UTF-8''fixtures.zip",
          policy: 'sandbox',
        },
      ];
      for (const { file, bytes, type, disposition, policy } of cases) {
        const served = await fetchMedia(user, `files/${file.id}`);
        expect({
          name: file.name,
          status: served.status,
          type: served.headers.get('content-type'),
          disposition: served.headers.get('content-disposition'),
          nosniff: served.headers.get('x-content-type-options'),
          policy: served.headers.get('content-security-policy'),
          length: served.headers.get('content-length'),
          body: new Uint8Array(await served.arrayBuffer()),
        }).toEqual({
          name: file.name,
          status: 200,
          type,
          disposition,
          nosniff: 'nosniff',
          policy,
          length: String(bytes.length),
          body: bytes,
        });
      }
      const stranger = await h.newUser();
      for (const file of [sharedVideo, sharedArchive]) {
        expect((await fetchMedia(stranger, `files/${file.id}`)).status).toBe(404);
      }
      expect(HEADS.length).toBe(3);
    });
  });

  // High tier (untrusted input). Bug caught, one each: markup or an executable stored as a video
  // or archive because of its name, and served as the type it claims; a Matroska or a movie with no
  // movie header (no player can start it) stored; a name no kind takes stored; an image named for
  // share_file not pointed to share_image; a webm or mov mislabelled by its extension served wrong.
  test('refuses bytes that are not the kind the name says, naming the reason', async () => {
    const { user, sessionId } = await sessionOf();
    const { shareFile } = await import('../modules/files/share');
    await withFolder(async (cwd) => {
      const files: Record<string, Uint8Array | string> = {
        'page.mp4': '<html><script>alert(1)</script></html>',
        'movie.webm': webmBytes({ docType: 'matroska' }),
        'broken.mp4': mp4Bytes({ withMoov: false }),
        'evil.zip': 'MZ\u0090\u0000 not a zip',
        'tool.exe': 'MZ',
        'shot.gif': animatedGifBytes(2),
        'empty.mp4': '',
        'actually-webm.mp4': webmBytes({ codecId: 'V_AV1' }),
        'clip.mov': mp4Bytes({ brand: 'qt  ', format: 'hvc1' }),
      };
      for (const [name, bytes] of Object.entries(files)) await writeFile(join(cwd, name), bytes);
      const outcome = async (path: string): Promise<string> =>
        shareFile({ userId: user, sessionId, cwd, path }).then(
          (file) => `ok ${file.kind} ${file.mime} ${file.codec}`,
          (error: unknown) => `refused ${(error as Error).message}`,
        );
      const names = Object.keys(files);
      const outcomes = Object.fromEntries(
        await Promise.all(names.map(async (name) => [name, await outcome(name)] as const)),
      );
      expect(outcomes).toEqual({
        'page.mp4': 'refused This file is not an MP4, QuickTime or WebM video the hub can read.',
        'movie.webm': 'refused This is not a WebM video (a Matroska file is not taken).',
        'broken.mp4': expect.stringContaining(
          'refused This video is damaged: it has no movie header',
        ) as unknown as string,
        'evil.zip': 'refused This file is not a .zip archive: its bytes are another format.',
        'tool.exe': expect.stringContaining('refused Only PDF, Word') as unknown as string,
        'shot.gif': expect.stringContaining('is shared with share_image') as unknown as string,
        'empty.mp4': 'refused This file is empty.',
        'actually-webm.mp4': 'ok video video/webm av1',
        'clip.mov': 'ok video video/quicktime hevc',
      });
    });
  });
});

describe('a video and a PDF are served in byte ranges, and every other kind whole', () => {
  // High tier (parser of a header from an untrusted client; data integrity). Bug caught, one each:
  // a seek returning the wrong bytes at a slice boundary of the stream (the video is five MiB, the
  // slice two); an out-of-range request answered 200 or 500; Accept-Ranges missing (a browser
  // cannot seek or, on Safari, play); a ZIP answered 206 (a download resumed into the wrong bytes).
  test('answers 206 with the asked bytes across a slice boundary, 416 past the end, and 200 for a ZIP', async () => {
    const { user, sessionId } = await sessionOf();
    const { shareFile } = await import('../modules/files/share');
    const { FILE_SLICE_BYTES } = await import('../modules/images/media');
    await withFolder(async (cwd) => {
      const video = mp4Bytes({ totalBytes: 5 * 1024 * 1024 });
      await writeFile(join(cwd, 'long.mp4'), video);
      await writeFile(join(cwd, 'fixtures.zip'), zipBytes());
      const stored = await shareFile({ userId: user, sessionId, cwd, path: 'long.mp4' });
      const archive = await shareFile({ userId: user, sessionId, cwd, path: 'fixtures.zip' });

      const first = FILE_SLICE_BYTES - 10;
      const last = FILE_SLICE_BYTES + 9;
      const part = await fetchMedia(user, `files/${stored.id}`, {
        range: `bytes=${first}-${last}`,
      });
      expect(part.status).toBe(206);
      expect(part.headers.get('accept-ranges')).toBe('bytes');
      expect(part.headers.get('content-range')).toBe(`bytes ${first}-${last}/${video.length}`);
      expect(new Uint8Array(await part.arrayBuffer())).toEqual(video.subarray(first, last + 1));

      const tail = await fetchMedia(user, `files/${stored.id}`, { range: 'bytes=-100' });
      expect(new Uint8Array(await tail.arrayBuffer())).toEqual(video.subarray(video.length - 100));

      const whole = await fetchMedia(user, `files/${stored.id}`);
      expect(whole.status).toBe(200);
      expect(new Uint8Array(await whole.arrayBuffer())).toEqual(video);

      const past = await fetchMedia(user, `files/${stored.id}`, {
        range: `bytes=${video.length}-`,
      });
      expect(past.status).toBe(416);
      expect(past.headers.get('content-range')).toBe(`bytes */${video.length}`);

      const download = await fetchMedia(user, `files/${archive.id}`, { range: 'bytes=0-3' });
      expect(download.status).toBe(200);
      expect(download.headers.get('accept-ranges')).toBeNull();
      expect((await download.arrayBuffer()).byteLength).toBe(archive.bytes);
    });
  });
});

describe('a media download the client abandons while the socket is full', () => {
  // High tier (data integrity: a request leaks until restart). Bug caught: the stream waited for
  // 'drain' only, so a client that closed the socket while the write buffer was full left the
  // request pending for good, holding its closure and a 2 MiB slice; one per aborted download.
  test('High: an aborted download left pending forever, with its drain and close listeners still attached', async () => {
    const { user, sessionId } = await sessionOf();
    const { shareFile } = await import('../modules/files/share');
    const { streamFileBytes, FILE_SLICE_BYTES } = await import('../modules/images/media');
    await withFolder(async (cwd) => {
      await writeFile(join(cwd, 'long.mp4'), mp4Bytes({ totalBytes: 3 * FILE_SLICE_BYTES }));
      const stored = await shareFile({ userId: user, sessionId, cwd, path: 'long.mp4' });

      const socket = Object.assign(new EventEmitter(), { destroyed: false });
      let wrote!: () => void;
      const firstWrite = new Promise<void>((resolve) => {
        wrote = resolve;
      });
      const writes: Array<number> = [];
      const response = Object.assign(socket, {
        write: (chunk: Buffer): boolean => {
          writes.push(chunk.length);
          wrote();
          return false;
        },
        end: (): void => undefined,
        destroy: (): void => undefined,
      });
      const streaming = streamFileBytes(response as unknown as ServerResponse, stored.id, {
        offset: 0,
        length: 3 * FILE_SLICE_BYTES,
      });
      await firstWrite;
      socket.emit('close');

      const outcome = await Promise.race([
        streaming.then(() => 'settled'),
        new Promise<string>((resolve) => setTimeout(() => resolve('pending'), 200)),
      ]);
      expect(outcome).toBe('settled');
      expect(writes).toEqual([FILE_SLICE_BYTES]);
      expect(socket.listenerCount('drain')).toBe(0);
      expect(socket.listenerCount('close')).toBe(0);
    });
  });
});

// The asker shares a file or image, as an agent does, and answers the call's result.
const shareFrom = async (
  run: Run,
  tool: 'share_file' | 'share_image',
  name: string,
  bytes: Uint8Array,
): Promise<{ text: string; isError: boolean }> => {
  await mkdir(run.options.cwd, { recursive: true });
  await writeFile(join(run.options.cwd, name), bytes);
  const definition = (run.options.hubTools?.tools ?? []).find(({ name: found }) => found === tool);
  if (definition === undefined) throw new Error(`the run has no ${tool}`);
  const result = (await definition.handler(
    { path: name },
    { signal: new AbortController().signal },
  )) as {
    content: Array<{ text: string }>;
    isError?: boolean;
  };
  return { text: result.content[0]?.text ?? '', isError: result.isError === true };
};

describe('a share over its cap is refused with the file, its size and the limit', () => {
  // High tier (data integrity: the video cap is what the database check and the hub's memory are
  // sized for). Bug caught, one each: the cap off by one in either direction (at the cap refused, a
  // byte over stored, which the table's check then refuses as an unnamed failure); a refusal that
  // does not say how big the file is and what the limit is (the chat draws "<name> · <size>. The
  // limit is <limit>."); an over-cap archive or image read in whole before being refused; a refused
  // share leaving a row.
  test('takes a video of exactly 50 MB, and refuses a byte more, an archive over 20 MB and a GIF over 10 MB', async () => {
    const { asker, user } = await chainOf(h, 'sm1');
    const atCap = await shareFrom(
      asker,
      'share_file',
      'cap.mp4',
      mp4Bytes({ totalBytes: FIFTY_MEBIBYTES }),
    );
    expect(atCap.isError).toBe(false);
    expect(atCap.text).toContain('(video, 52428800 bytes)');
    const over = await shareFrom(
      asker,
      'share_file',
      'over.mp4',
      mp4Bytes({ totalBytes: FIFTY_MEBIBYTES + 1 }),
    );
    const bigArchive = await shareFrom(
      asker,
      'share_file',
      'dist.tar',
      new Uint8Array(20 * 1024 * 1024 + 1),
    );
    const bigGif = await shareFrom(
      asker,
      'share_image',
      'long.gif',
      new Uint8Array(10 * 1024 * 1024 + 1),
    );
    const bigPdf = await shareFrom(
      asker,
      'share_file',
      'huge.pdf',
      new Uint8Array(20 * 1024 * 1024 + 1),
    );
    expect([over, bigArchive, bigGif, bigPdf].map(({ text, isError }) => [isError, text])).toEqual([
      [true, 'Share refused: over.mp4 · 50.1 MB. The limit is 50 MB.'],
      [true, 'Share refused: dist.tar · 20.1 MB. The limit is 20 MB.'],
      [true, 'Share refused: long.gif · 10.1 MB. The limit is 10 MB.'],
      [true, 'Share refused: huge.pdf · 20.1 MB. The limit is 20 MB.'],
    ]);
    const { sequelize } = await import('../database/models');
    const [counted] = await sequelize.query<{ n: number }>(
      `SELECT count(*)::int AS "n" FROM "sessionFiles" WHERE "sessionId" = $1`,
      { bind: [asker.sessionId], type: QueryTypes.SELECT },
    );
    expect(counted?.n).toBe(1);
    expect(user).toBeGreaterThan(0);
  });

  // Medium tier. Bug caught: the tool descriptions not naming the kinds an agent may now share or
  // their caps (the agent would never try a video, or would send 400 MB), or still saying a video
  // and a zip are refused.
  test('is stated in both share tools’ descriptions', () => {
    expect(SHARE_FILE_DESCRIPTION).toContain('a video, .mp4, .m4v, .webm, .mov (at most 50 MB)');
    expect(SHARE_FILE_DESCRIPTION).toContain(
      'an archive, .zip, .tar, .gz, .tgz, .bz2, .xz, .7z (at most 20 MB)',
    );
    expect(SHARE_FILE_DESCRIPTION).toContain('an animated GIF included, goes through share_image');
    expect(SHARE_FILE_DESCRIPTION).not.toContain('(an image, a zip, a video');
    expect(SHARE_IMAGE_DESCRIPTION).toContain(
      'An animated GIF is kept as it is and plays in the chat',
    );
    expect(SHARE_IMAGE_DESCRIPTION).toContain('at most 10 MB');
  });
});

describe('a shared video or archive is for the owner alone', () => {
  // High tier (data integrity: a model handed a video as an empty text attachment). Bug caught: a
  // shared video or ZIP passed to another agent by forward_file or attachmentIds, whose copy carries
  // no text and fails or confuses the receiver; a Word file the agent shared no longer passing.
  test('cannot be forwarded to an agent, while a Word file can', async () => {
    const { root, asker } = await chainOf(h, 'sm2');
    await shareFrom(asker, 'share_file', 'clip.mp4', mp4Bytes());
    await shareFrom(asker, 'share_file', 'notes.docx', docxBytes('hello'));
    const { sequelize } = await import('../database/models');
    const rows = await sequelize.query<{ id: string; kind: string }>(
      `SELECT "id", "kind" FROM "sessionFiles" WHERE "sessionId" = $1`,
      { bind: [asker.sessionId], type: QueryTypes.SELECT },
    );
    const idOf = (kind: string): string => rows.find((row) => row.kind === kind)?.id ?? '';
    const video = await toolsOf(asker)('forward_file', { fileId: idOf('video'), to: 'dispatcher' });
    expect(video.isError).toBe(true);
    expect(textOf(video)).toContain('cannot be forwarded');
    const word = await toolsOf(asker)('forward_file', { fileId: idOf('docx'), to: 'dispatcher' });
    expect(word.isError).toBeUndefined();
    expect(root.sessionId).not.toBe(asker.sessionId);
  });
});
