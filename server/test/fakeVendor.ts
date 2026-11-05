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
import type { Server } from 'bun';

// cspell:words mkfifo ustar

/*
 * A stand-in for a toolchain vendor that the toolchains tests run the hub's own fetch against: a
 * real server on a local port answering from routes a test sets, keyed by path and query, and
 * recording every request. A path no route answers is 404, as the vendors answer it. A test makes
 * a definition pointed at it with the definition file's factory (createNodeDefinition and the rest).
 *
 * Archives are built in the test with the system tar (`tarball` below), from a folder the test
 * fills; nothing is downloaded from a real vendor.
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

/*
 * A .tar.gz of `entries` under the folder `top`, made with the system tar. `rename` maps a member's
 * name in the archive to another (tar --transform, absolute names kept), for a member tar would
 * never write by itself, such as one that climbs out with `..`.
 */
export const tarball = (
  top: string,
  entries: Record<string, Entry>,
  rename: Record<string, string> = {},
): Uint8Array => {
  const work = mkdtempSync(join(tmpdir(), 'toolchain-fixture-'));
  try {
    const source = join(work, 'source');
    mkdirSync(join(source, top), { recursive: true });
    const modes = new Map<string, number>();
    for (const [path, entry] of Object.entries(entries)) {
      const at = join(source, top, path);
      mkdirSync(dirname(at), { recursive: true });
      if (entry === 'fifo') {
        const made = Bun.spawnSync(['mkfifo', at]);
        if (made.exitCode !== 0) throw new Error(`mkfifo failed: ${made.stderr.toString()}`);
      } else if (typeof entry === 'string') writeFileSync(at, entry);
      else if ('link' in entry) symlinkSync(entry.link, at);
      else if ('hardLink' in entry) linkSync(join(source, top, entry.hardLink), at);
      else if ('folder' in entry) {
        mkdirSync(at, { recursive: true });
        modes.set(`${top}/${path}/`, entry.folder);
      } else {
        writeFileSync(at, entry.text);
        chmodSync(at, entry.mode);
      }
    }
    const transforms = Object.entries(rename).map(([from, to]) => `--transform=s,^${from}$,${to},`);
    const out = join(work, 'out.tar');
    const made = Bun.spawnSync(['tar', '-cPf', out, '-C', source, ...transforms, top]);
    if (made.exitCode !== 0) throw new Error(`tar failed: ${made.stderr.toString()}`);
    const tar = new Uint8Array(readFileSync(out));
    setModes(tar, modes);
    return Bun.gzipSync(tar);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
};
