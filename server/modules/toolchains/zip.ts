import { createReadStream, createWriteStream, mkdirSync } from 'node:fs';
import { chmod, open, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Transform } from 'node:stream';
import type { TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32, createInflateRaw } from 'node:zlib';
import { ToolchainsError } from './errors';

// cspell:words EOCD

/*
 * Unpacking a .zip archive of a release (install.ts, docs/toolchains.md "Installing"): the one
 * archive kind the image's tar cannot read, and the form Chrome for Testing publishes its browsers
 * in. The hub reads it itself rather than run `unzip`: nothing is installed in the image for it,
 * and every limit tar gets from the install's byte count is held here per entry, since `unzip`
 * reports nothing until it has written.
 *
 * What is read is the archive's central directory, whose every entry is checked before the first
 * byte is written:
 *  - no zip64, no archive over several disks, no encrypted entry, and no method but stored (0) or
 *    deflate (8)
 *  - a name that is absolute, has a `..`, `.` or empty folder, a backslash or a NUL is refused,
 *    and so is a name that two entries share once the leading folders are dropped (tar's
 *    --keep-old-files)
 *  - an entry made on a Unix system that is a symlink or any other kind than a file or a folder
 *    is refused: a zip holds files and folders only
 *  - a file whose mode gives its owner no read bit is refused: it would install as a file nothing
 *    can read
 *  - the entries' declared sizes may not add up to more than the cap, which is the one tar's
 *    unpack has (unpack.ts UnpackLimits: `ratio` times the download, at least `floorBytes`). The
 *    entries themselves are at most 65,534: the end record counts them in 16 bits, and zip64, which
 *    would count more, is refused
 * Then each file is inflated into a file that did not exist (`wx`, so nothing is written through
 * anything), counting what comes out: a file longer or shorter than its header said, or whose
 * CRC-32 differs, refuses the install, as does a run past `ms`. A file keeps the mode the archive
 * gives it (tree.ts checkTree then refuses a setuid, setgid or world-writable one, as for tar),
 * and a folder is 0755. Every refusal is ToolchainsError archiveRefused; a full volume is left
 * as the raw ENOSPC the installer turns into noDiskSpace.
 */

const EOCD = 0x06_05_4b_50;
const CENTRAL = 0x02_01_4b_50;
const LOCAL = 0x04_03_4b_50;
const EOCD_BYTES = 22;
const MAX_COMMENT = 0xff_ff;
const UNIX = 3;
const KIND_MASK = 0o170_000;
const KIND_FILE = 0o100_000;
const KIND_FOLDER = 0o040_000;

interface Entry {
  // the path under the install's folder for it, after `strip` and `member`
  path: string;
  folder: boolean;
  mode: number;
  stored: boolean;
  crc: number;
  compressed: number;
  size: number;
  offset: number;
}

export interface UnzipOptions {
  file: string;
  into: string;
  // the archive's address and the toolchain's label, for what a refusal says
  url: string;
  label: string;
  strip: number;
  member: string | null;
  // the most the entries may add up to, and how long the unpack may run
  capBytes: number;
  ms: number;
  deadline?: AbortSignal;
}

const refused = (options: UnzipOptions, why: string): ToolchainsError =>
  new ToolchainsError(
    `${options.label}'s archive ${options.url} was refused: ${why}`,
    'conflict',
    'archiveRefused',
  );

const decoder = new TextDecoder('utf-8', { fatal: true });

// An entry's path as it will lie under the install, or null for an entry that is not part of it
// (outside `member`, or one of the leading folders stripped).
const placed = (options: UnzipOptions, name: string): string | null => {
  const parts = name.split('/');
  if (parts.at(-1) === '') parts.pop();
  if (
    name.startsWith('/') ||
    name.includes('\\') ||
    name.includes('\0') ||
    parts.some((part) => part === '' || part === '.' || part === '..')
  ) {
    throw refused(options, `${JSON.stringify(name)} is not a path inside the install`);
  }
  const { member } = options;
  if (member !== null && name.replace(/\/$/, '') !== member && !name.startsWith(`${member}/`)) {
    return null;
  }
  const kept = parts.slice(options.strip);
  return kept.length === 0 ? null : kept.join('/');
};

interface Raw {
  name: string;
  madeBy: number;
  flags: number;
  method: number;
  crc: number;
  compressed: number;
  size: number;
  attributes: number;
  offset: number;
  // where the next entry starts in the directory
  next: number;
}

const readRaw = (options: UnzipOptions, directory: Buffer, at: number): Raw => {
  if (at + 46 > directory.length || directory.readUInt32LE(at) !== CENTRAL) {
    throw refused(options, 'its central directory is damaged');
  }
  const nameLength = directory.readUInt16LE(at + 28);
  if (at + 46 + nameLength > directory.length) {
    throw refused(options, 'its central directory is damaged');
  }
  return {
    name: nameOf(options, directory.subarray(at + 46, at + 46 + nameLength)),
    madeBy: directory.readUInt16LE(at + 4),
    flags: directory.readUInt16LE(at + 8),
    method: directory.readUInt16LE(at + 10),
    crc: directory.readUInt32LE(at + 16),
    compressed: directory.readUInt32LE(at + 20),
    size: directory.readUInt32LE(at + 24),
    attributes: directory.readUInt32LE(at + 38),
    offset: directory.readUInt32LE(at + 42),
    next: at + 46 + nameLength + directory.readUInt16LE(at + 30) + directory.readUInt16LE(at + 32),
  };
};

const nameOf = (options: UnzipOptions, bytes: Buffer): string => {
  try {
    return decoder.decode(bytes);
  } catch {
    throw refused(options, 'an entry has a name that is not UTF-8');
  }
};

// One entry checked and placed, or null for one that is not part of the unpack (outside `member`,
// or a leading folder that is stripped).
const entryOf = (options: UnzipOptions, raw: Raw): Entry | null => {
  const { name, flags, method } = raw;
  // oxlint-disable-next-line no-bitwise -- the general purpose flags are a bit field
  if ((flags & 0b1000_0001) !== 0) throw refused(options, `${name} is encrypted`);
  if (method !== 0 && method !== 8) {
    throw refused(options, `${name} is packed with method ${method}, not stored or deflate`);
  }
  const path = placed(options, name);
  if (path === null) return null;
  // oxlint-disable-next-line no-bitwise -- a mode is a bit field; the Unix mode is the high half
  const unix = raw.madeBy >> 8 === UNIX ? raw.attributes >>> 16 : 0;
  // oxlint-disable-next-line no-bitwise -- a mode is a bit field
  const kind = unix & KIND_MASK;
  const folder = name.endsWith('/');
  if (kind !== 0 && kind !== KIND_FILE && kind !== KIND_FOLDER) {
    throw refused(options, `${name} is a symlink or a special file; a zip holds files only`);
  }
  if (kind !== 0 && folder !== (kind === KIND_FOLDER)) {
    throw refused(options, `${name} says it is a ${folder ? 'folder' : 'file'} twice, differently`);
  }
  // oxlint-disable-next-line no-bitwise -- a mode is a bit field
  const mode = unix & 0o7777 || 0o644;
  // oxlint-disable-next-line no-bitwise -- a mode is a bit field
  if (!folder && (mode & 0o400) === 0) {
    throw refused(options, `${name} has a mode its owner cannot read`);
  }
  return {
    path,
    folder,
    mode,
    stored: method === 0,
    crc: raw.crc,
    compressed: raw.compressed,
    size: raw.size,
    offset: raw.offset,
  };
};

// The central directory's bytes and how many entries it holds, from the end record.
const readDirectory = async (
  options: UnzipOptions,
  handle: Awaited<ReturnType<typeof open>>,
): Promise<{ directory: Buffer; count: number }> => {
  const { size } = await handle.stat();
  const tail = Buffer.alloc(Math.min(size, EOCD_BYTES + MAX_COMMENT));
  await handle.read(tail, 0, tail.length, size - tail.length);
  let end = tail.length - EOCD_BYTES;
  while (end >= 0 && tail.readUInt32LE(end) !== EOCD) end -= 1;
  if (end < 0) throw refused(options, 'it is not a zip archive');
  const count = tail.readUInt16LE(end + 10);
  const length = tail.readUInt32LE(end + 12);
  const start = tail.readUInt32LE(end + 16);
  if (tail.readUInt16LE(end + 4) + tail.readUInt16LE(end + 6) !== 0) {
    throw refused(options, 'it is split over several disks');
  }
  if (count === 0xff_ff || length === 0xff_ff_ff_ff || start === 0xff_ff_ff_ff) {
    throw refused(options, 'it is a zip64 archive');
  }
  if (start + length > size - tail.length + end) {
    throw refused(options, 'its central directory lies outside the file');
  }
  const directory = Buffer.alloc(length);
  await handle.read(directory, 0, length, start);
  return { directory, count };
};

// The central directory's entries, checked, in the archive's order.
const entriesOf = async (options: UnzipOptions): Promise<Array<Entry>> => {
  const handle = await open(options.file, 'r');
  try {
    const { directory, count } = await readDirectory(options, handle);
    const entries: Array<Entry> = [];
    const seen = new Set<string>();
    let declared = 0;
    let at = 0;
    for (let index = 0; index < count; index += 1) {
      const raw = readRaw(options, directory, at);
      at = raw.next;
      const entry = entryOf(options, raw);
      if (entry === null) continue;
      if (seen.has(entry.path)) {
        throw refused(options, `${entry.path} is in the archive more than once`);
      }
      seen.add(entry.path);
      declared += entry.size;
      if (declared > options.capBytes) {
        throw refused(
          options,
          `it unpacks to more than ${options.capBytes} bytes, its download's size times the limit`,
        );
      }
      entries.push(entry);
    }
    return entries;
  } finally {
    await handle.close();
  }
};

// Where an entry's data starts in the file, from its local header.
const dataStart = async (
  options: UnzipOptions,
  handle: Awaited<ReturnType<typeof open>>,
  entry: Entry,
): Promise<number> => {
  const header = Buffer.alloc(30);
  const { bytesRead } = await handle.read(header, 0, 30, entry.offset);
  if (bytesRead < 30 || header.readUInt32LE(0) !== LOCAL) {
    throw refused(options, `${entry.path} has no local header where the directory says`);
  }
  return entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
};

// Counts what passes, and fails it when it is longer than the entry's header says, or when it ends
// short of it or with another CRC-32.
const checking = (options: UnzipOptions, entry: Entry): Transform => {
  let size = 0;
  let crc = 0;
  return new Transform({
    transform: (chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback): void => {
      size += chunk.byteLength;
      if (size > entry.size) {
        done(refused(options, `${entry.path} is longer than the ${entry.size} bytes it declares`));
        return;
      }
      crc = crc32(chunk, crc);
      done(null, chunk);
    },
    flush: (done: TransformCallback): void => {
      if (size !== entry.size) {
        done(refused(options, `${entry.path} is ${size} bytes, not the ${entry.size} it declares`));
      } else if (crc === entry.crc) {
        done();
      } else {
        done(refused(options, `${entry.path} does not match its CRC-32`));
      }
    },
  });
};

const COLLISIONS = new Set(['EEXIST', 'ENOTDIR', 'EISDIR']);

/*
 * Unpacks the archive into the existing, empty folder `options.into`. Resolves once every file is
 * written; rejects with ToolchainsError archiveRefused for anything above, leaving whatever it had
 * written for the caller's staging folder to delete.
 */
export const unzip = async (options: UnzipOptions): Promise<void> => {
  const entries = await entriesOf(options);
  const signal = options.deadline ?? AbortSignal.timeout(options.ms);
  const handle = await open(options.file, 'r');
  try {
    for (const entry of entries) {
      const target = join(options.into, entry.path);
      try {
        if (entry.folder) {
          mkdirSync(target, { recursive: true, mode: 0o755 });
          continue;
        }
        mkdirSync(dirname(target), { recursive: true, mode: 0o755 });
        const start = await dataStart(options, handle, entry);
        if (entry.compressed === 0) {
          // only an empty file stored as such has no data; deflate always writes a few bytes
          if (!entry.stored || entry.size !== 0) {
            throw refused(options, `${entry.path} has no data`);
          }
          await writeFile(target, '', { flag: 'wx', mode: 0o600 });
        } else {
          await pipeline(
            createReadStream(options.file, { start, end: start + entry.compressed - 1 }),
            ...(entry.stored ? [] : [createInflateRaw()]),
            checking(options, entry),
            createWriteStream(target, { flags: 'wx', mode: 0o600 }),
            { signal },
          );
        }
        await chmod(target, entry.mode);
      } catch (error) {
        // a refusal already made (a CRC-32 that did not match) is the answer, even if the time
        // limit passed as it was being thrown
        if (error instanceof ToolchainsError) throw error;
        if (signal.aborted) {
          throw refused(options, `it took longer than ${options.ms / 1000} s to unpack`);
        }
        const { code } = error as NodeJS.ErrnoException;
        if (COLLISIONS.has(code ?? '')) {
          throw refused(options, `${entry.path} collides with another entry`);
        }
        if (code?.startsWith('Z_') === true) {
          throw refused(options, `${entry.path} is not valid deflate data (${code})`);
        }
        throw error;
      }
    }
  } finally {
    await handle.close();
  }
};
