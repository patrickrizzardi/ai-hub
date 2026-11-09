import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { Transform } from 'node:stream';
import type { TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { unpackAppImage } from './appimage';
import type { Archive } from './definition';
import { noDiskSpace, ToolchainsError } from './errors';
import { unzip } from './zip';

// cspell:words gunzip memlimit unsquashfs

/*
 * Unpacking one downloaded archive into an empty folder (install.ts addArchive), by kind:
 *  - .tar.gz: the image's GNU tar, fed the archive gunzipped in this process;
 *  - .tar.xz: the same tar, fed by the image's `xz -dc` (neither Node nor Bun reads xz);
 *  - .zip: the hub's own reader (zip.ts);
 *  - AppImage: the image's `unsquashfs` at the squashfs behind the ELF runtime (appimage.ts).
 * Every kind runs under the same limits (below): a time limit, and a cap on what the archive may
 * unpack to.
 */

/*
 * --same-permissions keeps the archive's modes, so the walk sees a setuid, setgid or
 * world-writable bit the archive asked for and refuses it (without it tar would strip them
 * silently and the archive would pass). --keep-old-files makes a member that names an existing file
 * fail the install instead of replacing it: a duplicate member in one archive (two of a release's
 * archives writing the same file are refused by the merge, tree.ts mergeInto).
 * --delay-directory-restore sets a folder's mode only after its contents are written, so a
 * read-only folder in the archive cannot stop them.
 */
const TAR_FLAGS = [
  '--no-same-owner',
  '--same-permissions',
  '--keep-old-files',
  '--delay-directory-restore',
];

/*
 * How far one archive's unpack may go before it is stopped and the install refused. tar reads the
 * archive decompressed by a stage that counts every byte it hands over, so the count bounds what
 * tar can write. The four real toolchains' files come to 3.0 to 3.6 times their download (Go
 * 1.27.3, Node 26.13.0, Python 3.13.18 and Rust 1.99.1, installed through this code; tar's headers
 * add a little more), Blender's and ffmpeg's xz archives to 3.1 to 3.5, and Inkscape's AppImage to
 * 3.6; the slowest unpack, Rust's 397 MB combined installer, took 8.2 s (findings §6), and
 * Blender's xz 14.5 s on a loaded host. A gzip bomb unpacks to about a thousand times its size.
 *  - ms: how long one archive's unpack may run, about 8 times the slowest one
 *  - ratio: the most an archive may unpack to, as a multiple of its download's length
 *  - floorBytes: the cap is never lower than this, so a small archive's tar headers and padding
 *    (10 KiB at the least) are not held against it
 */
export interface UnpackLimits {
  ms: number;
  ratio: number;
  floorBytes: number;
}

export const UNPACK_LIMITS: UnpackLimits = {
  ms: 2 * 60_000,
  ratio: 10,
  floorBytes: 64 * 1024 * 1024,
};

// the most memory `xz -dc` may use for a stream's dictionary: Blender's and ffmpeg's need 64 MiB
const XZ_MEMORY = '512MiB';

// what of a child's error output is kept, enough for the five lines a refusal quotes
const MAX_STDERR = 16 * 1024;

const NO_SPACE = /No space left on device/i;

// how a write to tar's input fails once tar has closed it
const INPUT_CLOSED = new Set(['EPIPE', 'ERR_STREAM_PREMATURE_CLOSE']);

export interface Unpacking {
  // the archive, its url the address that served it
  archive: Archive;
  file: string;
  bytes: number;
  into: string;
  label: string;
  limits: UnpackLimits;
}

const capOf = ({ bytes, limits }: Unpacking): number =>
  Math.max(bytes * limits.ratio, limits.floorBytes);

// What a child said on stderr (or why it could not start), and its exit code once it has closed.
interface Watched {
  said: { text: string };
  exited: Promise<number | null>;
}

const watch = (child: ChildProcess): Watched => {
  const said = { text: '' };
  const exited = new Promise<number | null>((resolve) => {
    child.once('close', resolve);
  });
  // a child that could not start says why here; one with no 'error' listener would throw
  child.once('error', (error) => {
    said.text += error.message;
  });
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    if (said.text.length < MAX_STDERR) said.text += chunk;
  });
  return { said, exited };
};

const firstLines = (text: string): string => text.trim().split('\n').slice(0, 5).join('; ');

const refused = (label: string, url: string, by: string, said: string): ToolchainsError =>
  new ToolchainsError(
    `${label}'s archive ${url} was refused by ${by}: ${said}`,
    'conflict',
    'archiveRefused',
  );

// How a tar unpack ended, for refusalOf to judge.
interface Ending {
  // why the hub stopped it, when it did
  halted: string | null;
  // how the feed into tar ended: null when it ran to the end
  fed: Error | null;
  inputClosed: boolean;
  tar: { code: number | null; said: string };
  // null for a .tar.gz
  xz: { code: number | null; said: string } | null;
}

/*
 * The refusal an unpack's ending calls for, or null when it ended well: stopped by the hub; xz
 * failing on a damaged or truncated stream (which ends tar's input early, and tar may call that a
 * clean end); or tar failing, or its input failing for a reason that is not tar having closed it.
 */
const refusalOf = (
  { archive, label }: Unpacking,
  { halted, fed, inputClosed, tar, xz }: Ending,
): ToolchainsError | null => {
  if (halted !== null) {
    return new ToolchainsError(
      `${label}'s archive ${archive.url} ${halted}; tar was stopped`,
      'conflict',
      'archiveRefused',
    );
  }
  if (xz !== null && xz.code !== 0 && fed === null) {
    return refused(label, archive.url, 'xz', firstLines(xz.said) || `exit ${xz.code ?? 'none'}`);
  }
  // a clean exit after tar closed its input: it read the archive to its end
  if (tar.code === 0 && (fed === null || inputClosed)) return null;
  if (NO_SPACE.test(tar.said)) return noDiskSpace(label);
  // tar's own words when it has any; else why its input failed (not gzip, say)
  const said = firstLines(tar.said) || fed?.message;
  return refused(label, archive.url, 'tar', said ?? `exit ${tar.code ?? 'none'}`);
};

/*
 * Unpacks the downloaded archive at `file`, `bytes` long, into the empty folder `into` with tar.
 * The archive is decompressed and fed to tar's input through a count (a .tar.gz by gunzip in this
 * process, a .tar.xz by `xz -dc`); tar and xz are killed, and the install refused
 * (ToolchainsError archiveRefused), when the count passes the archive's cap or the run passes
 * `limits.ms`. Returns only once both have exited, so nothing is still writing when the caller
 * checks the folder or deletes the staging folder.
 */
const unpackTar = async (unpacking: Unpacking): Promise<void> => {
  const { archive, file, into, limits } = unpacking;
  const cap = capOf(unpacking);
  // the time limit starts before the children do, since starting one blocks for a moment
  const children: Array<ChildProcess> = [];
  const feeding = new AbortController();
  // why the hub stopped tar, once it has
  const halted: { why: string | null } = { why: null };
  const killAll = (): void => {
    for (const child of children) child.kill('SIGKILL');
  };
  const stop = (why: string): void => {
    if (halted.why !== null) return;
    halted.why = why;
    feeding.abort();
    killAll();
  };
  const timer = setTimeout(() => {
    stop(`took longer than ${limits.ms / 1000} s to unpack`);
  }, limits.ms);
  const tar = spawn(
    'tar',
    [
      '-xf',
      '-',
      '-C',
      into,
      `--strip-components=${archive.strip}`,
      ...TAR_FLAGS,
      ...(archive.member === null ? [] : ['--', archive.member]),
    ],
    { stdio: ['pipe', 'ignore', 'pipe'] },
  );
  children.push(tar);
  const tarRun = watch(tar);
  // the xz that reads the file, for a .tar.xz; a bad stream is its exit code, not tar's
  const xz =
    archive.kind === 'tar.xz'
      ? spawn('xz', ['-dc', `--memlimit-decompress=${XZ_MEMORY}`, '--', file], {
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      : null;
  if (xz !== null) children.push(xz);
  const xzRun = xz === null ? null : watch(xz);
  let unpacked = 0;
  const count = new Transform({
    transform: (chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback): void => {
      unpacked += chunk.byteLength;
      if (unpacked > cap) {
        stop(`unpacks to more than ${cap} bytes, ${limits.ratio} times its download`);
        done(new Error('the unpack cap was passed'));
        return;
      }
      done(null, chunk);
    },
  });
  const decoded =
    xz === null
      ? pipeline(createReadStream(file), createGunzip(), count, tar.stdin, {
          signal: feeding.signal,
        })
      : pipeline(xz.stdout, count, tar.stdin, { signal: feeding.signal });
  const fed = await decoded.then(
    () => null,
    (error: unknown) => (error instanceof Error ? error : new Error(String(error))),
  );
  // tar closes its input when it exits, and under load that can reach the feed before the last
  // write is acknowledged; any other failure means tar was handed an incomplete archive, and
  // whatever it would make of the rest is not the vendor's
  const inputClosed = fed !== null && INPUT_CLOSED.has((fed as NodeJS.ErrnoException).code ?? '');
  if (fed !== null && !inputClosed) killAll();
  const tarCode = await tarRun.exited;
  const xzCode = xzRun === null ? null : await xzRun.exited;
  clearTimeout(timer);

  const refusal = refusalOf(unpacking, {
    halted: halted.why,
    fed,
    inputClosed,
    tar: { code: tarCode, said: tarRun.said.text },
    xz: xzRun === null ? null : { code: xzCode, said: xzRun.said.text },
  });
  if (refusal !== null) throw refusal;
};

// An AppImage, unpacked at its squashfs by the image's unsquashfs, never run (appimage.ts).
const unpackSquashfs = async (unpacking: Unpacking): Promise<void> =>
  unpackAppImage({
    file: unpacking.file,
    bytes: unpacking.bytes,
    into: unpacking.into,
    url: unpacking.archive.url,
    label: unpacking.label,
    capBytes: capOf(unpacking),
    ms: unpacking.limits.ms,
  });

// A zip, unpacked by the hub's own reader.
const unpackZip = async (unpacking: Unpacking): Promise<void> =>
  unzip({
    file: unpacking.file,
    into: unpacking.into,
    url: unpacking.archive.url,
    label: unpacking.label,
    strip: unpacking.archive.strip,
    member: unpacking.archive.member,
    capBytes: capOf(unpacking),
    ms: unpacking.limits.ms,
  });

export const UNPACKERS: Record<Archive['kind'], (unpacking: Unpacking) => Promise<void>> = {
  'tar.gz': unpackTar,
  'tar.xz': unpackTar,
  zip: unpackZip,
  appimage: unpackSquashfs,
};
