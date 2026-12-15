import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import type { Server } from 'bun';

// cspell:words mkfifo ustar mksquashfs noappend shentsize shnum shoff xattrs xzball hsqs unsquashfs

/*
 * A stand-in for a toolchain vendor that the toolchains tests run the hub's own fetch against: a
 * real server on a local port answering from routes a test sets, keyed by path and query, and
 * recording every request. A path no route answers is 404, as the vendors answer it. A test makes
 * a definition pointed at it with the definition file's factory (createNodeDefinition and the rest).
 *
 * Archives are built in the test with the system tar (`tarball` below), from a folder the test
 * fills, or written byte by byte for a zip (`zipball`); nothing is downloaded from a real vendor.
 */

export type Route = (request: Request) => Response | Promise<Response>;

export interface FakeVendor {
  // http://127.0.0.1:<port>, the origin a definition pointed at it lists
  origin: string;
  routes: Map<string, Route>;
  // every request, as "<method> <path and query>"
  seen: Array<string>;
  // how many requests reached the path (and query), any method
  hits: (path: string) => number;
  stop: () => Promise<void>;
}

export const startFakeVendor = (): FakeVendor => {
  const routes = new Map<string, Route>();
  const seen: Array<string> = [];
  const server: Server<undefined> = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url);
      const path = `${url.pathname}${url.search}`;
      seen.push(`${request.method} ${path}`);
      const route = routes.get(path);
      return route === undefined ? new Response('Not Found', { status: 404 }) : route(request);
    },
  });
  return {
    origin: `http://127.0.0.1:${server.port}`,
    routes,
    seen,
    hits: (path) => seen.filter((line) => line.slice(line.indexOf(' ') + 1) === path).length,
    stop: async () => server.stop(true),
  };
};

// A 302 to `location`, the way go.dev and github.com send a download elsewhere.
export const redirectTo =
  (location: string): Route =>
  () =>
    new Response(null, { status: 302, headers: { location } });

export const sha256Of = (bytes: Uint8Array): string =>
  new Bun.CryptoHasher('sha256').update(bytes).digest('hex');

/*
 * What goes in a fixture archive, by path under its top folder:
 *  - a string is a file with that text (mode 0644)
 *  - { link } a symlink with that target text
 *  - { mode, text } a file with that mode, setuid and setgid bits included
 *  - { hardLink } a second name for the file at that path, listed earlier in the same entries
 *  - { folder } an empty folder with that mode, set in the archive's header, so a mode tar would
 *    not archive from disk (a folder no one may read is left out) is still what the archive asks
 *  - 'fifo' a named pipe
 */
export type Entry =
  | string
  | { link: string }
  | { mode: number; text: string }
  | { hardLink: string }
  | { folder: number }
  | 'fifo';

const TAR_BLOCK = 512;

/*
 * Sets each named member's mode in an uncompressed tar's headers, in place, and its header's
 * checksum to match (the ustar layout GNU tar writes: name at 0, mode at 100, size at 124, checksum
 * at 148).
 */
const setModes = (tar: Uint8Array, modes: ReadonlyMap<string, number>): void => {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const field = (at: number, length: number): string =>
    decoder.decode(tar.subarray(at, at + length)).replace(/\0[\s\S]*$/, '');
  for (let at = 0; at + TAR_BLOCK <= tar.length && tar[at] !== 0;) {
    const size = Number.parseInt(field(at + 124, 12).trim() || '0', 8);
    const mode = modes.get(field(at, 100));
    if (mode !== undefined) {
      tar.set(encoder.encode(`${mode.toString(8).padStart(7, '0')}\0`), at + 100);
      tar.fill(0x20, at + 148, at + 156);
      let sum = 0;
      for (const byte of tar.subarray(at, at + TAR_BLOCK)) sum += byte;
      tar.set(encoder.encode(`${sum.toString(8).padStart(6, '0')}\0 `), at + 148);
    }
    at += TAR_BLOCK + Math.ceil(size / TAR_BLOCK) * TAR_BLOCK;
  }
};

// Writes `entries` under `root/top` (or `root` when `top` is empty), noting in `modes` the header
// modes a tar must carry for the folders that ask for one.
const fillTree = (
  root: string,
  top: string,
  entries: Record<string, Entry>,
  modes: Map<string, number>,
): void => {
  mkdirSync(join(root, top), { recursive: true });
  for (const [path, entry] of Object.entries(entries)) {
    const at = join(root, top, path);
    mkdirSync(dirname(at), { recursive: true });
    if (entry === 'fifo') {
      const made = Bun.spawnSync(['mkfifo', at]);
      if (made.exitCode !== 0) throw new Error(`mkfifo failed: ${made.stderr.toString()}`);
    } else if (typeof entry === 'string') writeFileSync(at, entry);
    else if ('link' in entry) symlinkSync(entry.link, at);
    else if ('hardLink' in entry) linkSync(join(root, top, entry.hardLink), at);
    else if ('folder' in entry) {
      mkdirSync(at, { recursive: true });
      modes.set(`${top}/${path}/`, entry.folder);
    } else {
      writeFileSync(at, entry.text);
      chmodSync(at, entry.mode);
    }
  }
};

const tarBytes = (
  top: string,
  entries: Record<string, Entry>,
  rename: Record<string, string>,
): Uint8Array<ArrayBuffer> => {
  const work = mkdtempSync(join(tmpdir(), 'toolchain-fixture-'));
  try {
    const source = join(work, 'source');
    const modes = new Map<string, number>();
    fillTree(source, top, entries, modes);
    const transforms = Object.entries(rename).map(([from, to]) => `--transform=s,^${from}$,${to},`);
    const out = join(work, 'out.tar');
    const made = Bun.spawnSync([
      'tar',
      '-cPf',
      out,
      '--mtime=@0',
      '-C',
      source,
      ...transforms,
      top,
    ]);
    if (made.exitCode !== 0) throw new Error(`tar failed: ${made.stderr.toString()}`);
    const tar = new Uint8Array(readFileSync(out));
    setModes(tar, modes);
    return tar;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
};

/*
 * A .tar.gz of `entries` under the folder `top`, made with the system tar. `rename` maps a member's
 * name in the archive to another (tar --transform, absolute names kept), for a member tar would
 * never write by itself, such as one that climbs out with `..`.
 */
export const tarball = (
  top: string,
  entries: Record<string, Entry>,
  rename: Record<string, string> = {},
): Uint8Array => Bun.gzipSync(tarBytes(top, entries, rename));

// The same archive packed with xz (the system's `xz`, as the installer's is), the way Blender's and
// ffmpeg's .tar.xz are.
export const xzball = (
  top: string,
  entries: Record<string, Entry>,
  rename: Record<string, string> = {},
): Uint8Array => {
  const packed = Bun.spawnSync(['xz', '-c'], {
    stdin: Buffer.from(tarBytes(top, entries, rename)),
  });
  if (packed.exitCode !== 0) throw new Error(`xz failed: ${packed.stderr.toString()}`);
  return new Uint8Array(packed.stdout);
};

/*
 * A type-2 AppImage of `entries` (paths under the filesystem's root; there is no top folder): a
 * 4 KiB stand-in for the ELF runtime, then a squashfs made by the system's mksquashfs from a folder
 * filled as a tarball's is. The stand-in carries what the installer reads of the real one: the ELF
 * magic, 64-bit little-endian, the "AI" 0x02 marker, and a section header table that ends exactly
 * where the squashfs starts (`e_shoff + e_shentsize * e_shnum`). It runs nothing. `fault` damages
 * one thing:
 *  - 'not-elf': the file starts with other bytes
 *  - 'not-type-2': the marker says type 1
 *  - 'offset-past-end': the header table ends beyond the file
 *  - 'offset-elsewhere': the header table ends 8 bytes into the squashfs, where its magic is not
 *  - 'garbage': the squashfs magic, then bytes that are no filesystem (unsquashfs cannot read it)
 *  - 'corrupt-data': a real filesystem whose first data block is damaged, so it lists but cannot
 *    be unpacked
 * and `patch` swaps one byte string of the same length for another inside the squashfs, whose
 * metadata is then written uncompressed (-noI) so the string is there to find: a directory entry
 * renamed `..`, which mksquashfs itself would never write.
 */
export type AppImageFault =
  'not-elf' | 'not-type-2' | 'offset-past-end' | 'offset-elsewhere' | 'garbage' | 'corrupt-data';

// the squashfs superblock is 96 bytes; the first data block follows it
const SUPERBLOCK_BYTES = 96;

const RUNTIME_BYTES = 4096;

const SECTION_ENTRIES = 3;

export const appImage = (
  entries: Record<string, Entry>,
  { fault, patch }: { fault?: AppImageFault; patch?: [from: string, to: string] } = {},
): Uint8Array => {
  const work = mkdtempSync(join(tmpdir(), 'toolchain-fixture-'));
  try {
    const source = join(work, 'source');
    fillTree(source, '', entries, new Map());
    const out = join(work, 'out.squashfs');
    const made = Bun.spawnSync([
      'mksquashfs',
      source,
      out,
      '-noappend',
      '-quiet',
      '-no-progress',
      '-no-xattrs',
      ...(patch === undefined ? [] : ['-noI', '-noD', '-noF', '-noX']),
    ]);
    if (made.exitCode !== 0) throw new Error(`mksquashfs failed: ${made.stderr.toString()}`);
    let squashfs = Buffer.from(readFileSync(out));
    if (patch !== undefined) {
      const [from, to] = patch;
      if (from.length !== to.length || squashfs.indexOf(from) !== squashfs.lastIndexOf(from)) {
        throw new Error(`${from} is not one place of the same length as ${to} in the squashfs`);
      }
      squashfs = Buffer.from(squashfs.toString('latin1').replace(from, to), 'latin1');
    }
    if (fault === 'garbage') {
      squashfs = Buffer.concat([Buffer.from('hsqs'), Buffer.alloc(200, 0xa5)]);
    }
    if (fault === 'corrupt-data') {
      squashfs.fill(0xff, SUPERBLOCK_BYTES + 2, SUPERBLOCK_BYTES + 12);
    }
    const runtime = Buffer.alloc(RUNTIME_BYTES);
    runtime.set([0x7f, 0x45, 0x4c, 0x46, 2, 1], 0);
    runtime.set([0x41, 0x49, fault === 'not-type-2' ? 1 : 2], 8);
    // the table ends at RUNTIME_BYTES, where the squashfs starts, or elsewhere for a fault
    let ends = RUNTIME_BYTES;
    if (fault === 'offset-past-end') ends = 2 ** 30;
    else if (fault === 'offset-elsewhere') ends = RUNTIME_BYTES + 8;
    // e_shoff, e_shentsize and e_shnum: the table's start, one entry's size and the entry count, so
    // the squashfs starts at e_shoff + e_shentsize * e_shnum (a count of 1 would hide a formula
    // that left the count out)
    runtime.writeBigUInt64LE(BigInt(ends - 64 * SECTION_ENTRIES), 0x28);
    runtime.writeUInt16LE(64, 0x3a);
    runtime.writeUInt16LE(SECTION_ENTRIES, 0x3c);
    if (fault === 'not-elf') runtime.write('#!/bin/sh\n', 0);
    return Buffer.concat([runtime, squashfs]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
};

/*
 * What goes in a fixture zip, by full name in the archive (a name ending in `/` is a folder):
 *  - a string is a file with that text, deflated, mode 0644
 *  - { text, mode, stored, size, crc, encrypted } a file with those settings; `size` and `crc` are
 *    what the headers claim (the real ones when left out), so a test can make a header lie
 *  - { link } a symlink with that target text, which a zip holds as a file of the target's bytes
 *    marked with a Unix symlink mode
 */
export type ZipItem =
  | string
  | {
      text: string;
      mode?: number;
      stored?: boolean;
      size?: number;
      crc?: number;
      encrypted?: boolean;
      // the compression method the headers claim, whatever the data is
      method?: number;
    }
  | { link: string };

// 1980-01-01, the earliest date a zip can hold: (year - 1980) * 512 + month * 32 + day
const ZIP_DATE = 33;

// Unix made it (3), by version 2.0 of the format
const MADE_BY_UNIX = 3 * 256 + 20;

interface ZipEntrySpec {
  name: string;
  data: Uint8Array;
  stored: boolean;
  crc: number;
  // what the headers say the file's length is
  size: number;
  flags: number;
  // the compression method the central directory claims, when it is not the real one
  method: number | null;
  // the Unix mode, file type included
  mode: number;
}

interface ZipOptions {
  text: string;
  link: boolean;
  mode?: number;
  stored?: boolean;
  size?: number;
  crc?: number;
  encrypted?: boolean;
  method?: number;
}

const optionsOf = (item: ZipItem): ZipOptions => {
  if (typeof item === 'string') return { text: item, link: false };
  if ('link' in item) return { text: item.link, link: true };
  return { ...item, link: false };
};

const specOf = (name: string, item: ZipItem): ZipEntrySpec => {
  const folder = name.endsWith('/');
  const options = optionsOf(item);
  const data = new TextEncoder().encode(folder ? '' : options.text);
  let mode = 0o100_000 + (options.mode ?? 0o644);
  if (folder) mode = 0o040_755;
  else if (options.link) mode = 0o120_777;
  return {
    name,
    data,
    stored: folder || options.stored === true,
    crc: options.crc ?? crc32(data),
    size: options.size ?? data.length,
    flags: options.encrypted === true ? 1 : 0,
    method: options.method ?? null,
    mode,
  };
};

// A file's local header and name, then its (stored or raw-deflated) data.
const localEntry = (spec: ZipEntrySpec, packed: Uint8Array): Array<Uint8Array> => {
  const name = new TextEncoder().encode(spec.name);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04_03_4b_50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(spec.flags, 6);
  header.writeUInt16LE(spec.stored ? 0 : 8, 8);
  header.writeUInt16LE(ZIP_DATE, 12);
  header.writeUInt32LE(spec.crc, 14);
  header.writeUInt32LE(packed.length, 18);
  header.writeUInt32LE(spec.size, 22);
  header.writeUInt16LE(name.length, 26);
  return [header, name, packed];
};

// The central directory's record for the file whose local header is at `offset`.
const centralEntry = (
  spec: ZipEntrySpec,
  packedLength: number,
  offset: number,
): Array<Uint8Array> => {
  const name = new TextEncoder().encode(spec.name);
  const entry = Buffer.alloc(46);
  entry.writeUInt32LE(0x02_01_4b_50, 0);
  entry.writeUInt16LE(MADE_BY_UNIX, 4);
  entry.writeUInt16LE(20, 6);
  entry.writeUInt16LE(spec.flags, 8);
  entry.writeUInt16LE(spec.method ?? (spec.stored ? 0 : 8), 10);
  entry.writeUInt16LE(ZIP_DATE, 14);
  entry.writeUInt32LE(spec.crc, 16);
  entry.writeUInt32LE(packedLength, 20);
  entry.writeUInt32LE(spec.size, 24);
  entry.writeUInt16LE(name.length, 28);
  // the mode is the high half of the external attributes
  entry.writeUInt32LE(spec.mode * 65_536, 38);
  entry.writeUInt32LE(offset, 42);
  return [entry, name];
};

/*
 * A .zip of `items`, in the order given (a name may appear twice), written byte by byte: stored or
 * raw-deflated data, a local header for each, the central directory, then the end record. Every
 * entry is marked as made on Unix so its mode travels in the high half of the external attributes.
 */
export const zipball = (items: ReadonlyArray<[string, ZipItem]>): Uint8Array => {
  const locals: Array<Uint8Array> = [];
  const central: Array<Uint8Array> = [];
  let offset = 0;
  for (const [name, item] of items) {
    const spec = specOf(name, item);
    const packed = spec.stored ? spec.data : deflateRawSync(spec.data);
    const local = localEntry(spec, packed);
    central.push(...centralEntry(spec, packed.length, offset));
    locals.push(...local);
    offset += local.reduce((sum, part) => sum + part.length, 0);
  }
  const length = central.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06_05_4b_50, 0);
  end.writeUInt16LE(items.length, 8);
  end.writeUInt16LE(items.length, 10);
  end.writeUInt32LE(length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...central, end]);
};
