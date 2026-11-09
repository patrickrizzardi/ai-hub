import { spawn } from 'node:child_process';
import { open } from 'node:fs/promises';
import { ToolchainsError } from './errors';

// cspell:words appimage AppImage squashfs unsquashfs hsqs shoff shentsize shnum xattrs

/*
 * Unpacking a type-2 AppImage of a release (install.ts, docs/toolchains.md "Installing"): an ELF
 * runtime with a squashfs filesystem appended to it. The usual way to open one is to run it with
 * `--appimage-extract`, which executes the vendor's runtime on the hub, outside any sandbox, on a
 * file the hub has just downloaded; the checksum would be all that stood between a changed download
 * and code running as the hub's user. So the hub never runs the file. It reads where the squashfs
 * starts out of the ELF header, which is the end of the section header table (`e_shoff +
 * e_shentsize * e_shnum`), checks the squashfs magic there, and hands that offset to the image's
 * `unsquashfs`, which reads the filesystem and executes nothing in it.
 *
 * Before it writes anything, `unsquashfs -ll` lists the filesystem and the regular files' sizes are
 * added up: a squashfs that would unpack past the cap (the archive's download times the unpack
 * ratio, unpack.ts UNPACK_LIMITS) is refused, as a tar's count refuses a bomb. The listing and the
 * unpack share one time limit. What unsquashfs wrote is then judged by tree.ts like any other
 * archive's tree: a squashfs can hold a device node, a setuid file, a symlink that leaves the
 * folder or a hard link, and unsquashfs (not root here) makes what it can of them.
 */

const ELF_MAGIC = [0x7f, 0x45, 0x4c, 0x46];
const SQUASHFS_MAGIC = 'hsqs';

// the AppImage type-2 marker: "AI" then 0x02, at byte 8 of the ELF header's padding
const APPIMAGE_TYPE_2 = [0x41, 0x49, 0x02];

const ELF_HEADER_BYTES = 64;

// what of unsquashfs's output is kept: its listing is read as it comes, its errors are few
const MAX_STDERR = 16 * 1024;

const refused = (label: string, url: string, why: string): ToolchainsError =>
  new ToolchainsError(
    `${label}'s archive ${url} was refused: ${why}`,
    'conflict',
    'archiveRefused',
  );

/*
 * Where the squashfs starts in the AppImage at `file`, `bytes` long. Throws ToolchainsError
 * archiveRefused for a file that is not a 64-bit little-endian ELF carrying the type-2 marker,
 * whose header table ends outside the file, or that holds no squashfs magic where it ends.
 */
export const squashfsOffset = async (
  file: string,
  bytes: number,
  label: string,
  url: string,
): Promise<number> => {
  const handle = await open(file, 'r');
  try {
    const header = Buffer.alloc(ELF_HEADER_BYTES);
    const read = await handle.read(header, 0, ELF_HEADER_BYTES, 0);
    if (read.bytesRead < ELF_HEADER_BYTES || !ELF_MAGIC.every((byte, at) => header[at] === byte)) {
      throw refused(label, url, 'it is not an AppImage (no ELF header)');
    }
    // EI_CLASS 2 (64-bit), EI_DATA 1 (little-endian)
    if (header[4] !== 2 || header[5] !== 1) {
      throw refused(label, url, 'it is not a 64-bit little-endian AppImage');
    }
    if (!APPIMAGE_TYPE_2.every((byte, at) => header[8 + at] === byte)) {
      throw refused(label, url, 'it is not a type-2 AppImage');
    }
    const offset =
      header.readBigUInt64LE(0x28) + BigInt(header.readUInt16LE(0x3a) * header.readUInt16LE(0x3c));
    if (offset + BigInt(SQUASHFS_MAGIC.length) > BigInt(bytes)) {
      throw refused(label, url, 'its ELF header ends outside the file');
    }
    const magic = Buffer.alloc(SQUASHFS_MAGIC.length);
    await handle.read(magic, 0, magic.length, Number(offset));
    if (magic.toString('latin1') !== SQUASHFS_MAGIC) {
      throw refused(label, url, 'no squashfs follows its ELF runtime');
    }
    return Number(offset);
  } finally {
    await handle.close();
  }
};

const firstLines = (text: string): string =>
  text.trim().split('\n').slice(0, 5).join('; ') || 'no message';

// a regular file in `unsquashfs -ll`: "-rw-r--r-- root/root      40270 2026-05-05 00:58 path"
const REGULAR_FILE = /^-\S+\s+\S+\s+(\d+)\s/;

/*
 * One unsquashfs run. `onLine` sees each line of its output as it arrives (a listing is read this
 * way, never held whole). Resolves with the exit code and the start of what it wrote to stderr.
 */
const runUnsquashfs = async (
  args: ReadonlyArray<string>,
  signal: AbortSignal,
  onLine: (line: string) => void,
): Promise<{ code: number | null; stderr: string }> => {
  const child = spawn('unsquashfs', [...args], { stdio: ['ignore', 'pipe', 'pipe'], signal });
  let stderr = '';
  let pending = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    if (stderr.length < MAX_STDERR) stderr += chunk;
  });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    pending += chunk;
    const lines = pending.split('\n');
    pending = lines.pop() ?? '';
    for (const line of lines) onLine(line);
  });
  // a spawn that failed (no unsquashfs on PATH) or was aborted says so here
  child.once('error', (error) => {
    stderr += error.message;
  });
  const code = await new Promise<number | null>((resolve) => {
    child.once('close', resolve);
  });
  if (pending !== '') onLine(pending);
  return { code, stderr };
};

/*
 * Unpacks the AppImage at `file`, `bytes` long, into the empty folder `into`: nothing outside it
 * is written. Throws ToolchainsError archiveRefused for a file that is no AppImage, a filesystem
 * that would unpack past `capBytes` or take longer than `ms`, and any failure of unsquashfs.
 */
export const unpackAppImage = async ({
  file,
  bytes,
  into,
  url,
  label,
  capBytes,
  ms,
}: {
  file: string;
  bytes: number;
  into: string;
  url: string;
  label: string;
  capBytes: number;
  ms: number;
}): Promise<void> => {
  const offset = await squashfsOffset(file, bytes, label, url);
  const limit = new AbortController();
  const timer = setTimeout(() => {
    limit.abort();
  }, ms);
  // read after each run, never narrowed by an earlier check of the same signal
  const timedOut = (): boolean => limit.signal.aborted;
  const tooLong = (): ToolchainsError =>
    refused(label, url, `took longer than ${ms / 1000} s to unpack; unsquashfs was stopped`);
  try {
    let total = 0;
    const listing = await runUnsquashfs(
      ['-ll', '-o', String(offset), file],
      limit.signal,
      (line) => {
        total += Number(REGULAR_FILE.exec(line)?.[1] ?? 0);
      },
    );
    if (timedOut()) throw tooLong();
    if (listing.code !== 0) {
      throw refused(label, url, `unsquashfs could not read it: ${firstLines(listing.stderr)}`);
    }
    if (total > capBytes) {
      throw refused(label, url, `unpacks to more than ${capBytes} bytes; unsquashfs was not run`);
    }
    const unpacked = await runUnsquashfs(
      ['-no-progress', '-no-xattrs', '-o', String(offset), '-d', into, file],
      limit.signal,
      () => undefined,
    );
    if (timedOut()) throw tooLong();
    if (unpacked.code !== 0) {
      throw refused(label, url, `unsquashfs failed: ${firstLines(unpacked.stderr)}`);
    }
  } finally {
    clearTimeout(timer);
  }
};
