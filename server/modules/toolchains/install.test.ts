import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import {
  appImage,
  redirectTo,
  sha256Of,
  startFakeVendor,
  tarball,
  xzball,
  zipball,
} from '../../test/fakeVendor';
import type { AppImageFault, Entry, FakeVendor, ZipItem } from '../../test/fakeVendor';
import type { Archive, ToolchainDefinition } from './definition';
import { createBlenderDefinition } from './definitions/blender';
import { createFfmpegDefinition } from './definitions/ffmpeg';
import { createGoDefinition } from './definitions/go';
import { createInkscapeDefinition } from './definitions/inkscape';
import { createNodeDefinition } from './definitions/node';
import { createPlaywrightDefinition } from './definitions/playwright';
import { createPythonDefinition } from './definitions/python';
import { createRustDefinition, SCCACHE_VERSION } from './definitions/rust';
import { ToolchainsError } from './errors';
import type { ToolchainsErrorCode } from './errors';
import { createInstaller } from './install';
import type { Installed } from './install';
import { installPath, stagingPath } from './paths';
import { checkTree, forceRemove, STRICT_TREE } from './tree';
import { UNPACK_LIMITS } from './unpack';
import type { UnpackLimits } from './unpack';

/*
 * Installing a toolchain (install.ts, tree.ts) against fake vendors at the network boundary: real
 * fetches to local servers, real tar, a real scratch cache root. High tier: the archive is
 * untrusted input that the hub unpacks into a folder agents then execute from, and the cache's
 * integrity (a refused install leaves nothing; an install is exactly what was verified) is the
 * contract.
 *
 * More than eight cases, each a boundary the installer must hold, by the brief that asked for them:
 * one good install per vendor format (four checksum formats and layouts, Rust's three-component
 * merge among them), the three ways a download is unverifiable, a redirect off the definition's
 * hosts, one row per thing an archive may not bring (each a separate check in tree.ts, a separate
 * tar refusal, or a separate unpack limit), one row per way a release's archives may combine into
 * something none of them is alone (each a separate step: the per-archive check, the merge, the
 * check of the whole), shared downloads, the startup sweep and a removal.
 *
 * The media toolchains (ffmpeg, Blender, Inkscape) add more than eight rows, each a boundary the
 * installer must hold that no earlier row reaches, by the brief that asked for them (a `.tar.xz`
 * and an AppImage are two new archive kinds that unpack through two new child processes, a mirror
 * list is a new way for the bytes to arrive, a hard link and a dropped absolute symlink are two new
 * exceptions to the tree check, and a program alias is a new thing the hub writes): one good
 * install per kind of release (a tar.xz with mirrors, an ffmpeg release read from a GitHub-shaped
 * listing, an AppImage with fonts and an alias); three ways mirrors can serve (the first down, the
 * first serving other bytes, none); three ways a .tar.xz can be hostile or broken (a damaged
 * stream, a bomb, a stalled unpack); one row per way an AppImage can be hostile (the squashfs's own
 * `..` name, an absolute symlink not named for dropping, a fifo, a file that is not an AppImage,
 * not type 2, a header table ending outside the file or where no squashfs is, a squashfs that
 * cannot be listed or cannot be unpacked, a bomb, a stalled unpack), a setuid file's bit never reaching an install, the alias path an archive may not bring,
 * the hard link rule in tree.ts at its edge (a name outside the tree), and two mistakes in a
 * definition's own paths.
 */

let vendor: FakeVendor;
let mirror: FakeVendor;
let stranger: FakeVendor;
let root: string;

beforeAll(() => {
  vendor = startFakeVendor();
  mirror = startFakeVendor();
  stranger = startFakeVendor();
});

beforeEach(() => {
  for (const fake of [vendor, mirror, stranger]) {
    fake.routes.clear();
    fake.seen.length = 0;
  }
  root = mkdtempSync(join(tmpdir(), 'toolchains-root-'));
});

afterEach(async () => {
  await forceRemove(root);
});

afterAll(async () => {
  await Promise.all([vendor.stop(), mirror.stop(), stranger.stop()]);
});

const nodeOf = (): ToolchainDefinition => createNodeDefinition({ dist: `${vendor.origin}/dist` });
const goOf = (): ToolchainDefinition =>
  createGoDefinition({ site: vendor.origin, downloads: mirror.origin });
const rustOf = (): ToolchainDefinition =>
  createRustDefinition({
    dist: `${vendor.origin}/dist`,
    site: vendor.origin,
    assets: vendor.origin,
  });
const pythonOf = (): ToolchainDefinition =>
  createPythonDefinition({ api: vendor.origin, site: vendor.origin, assets: mirror.origin });

const bytesOf = (text: string): Response => new Response(text);

// A Node release on the fake: SHASUMS256.txt with another platform's line first, and the archive.
const serveNode = (version: string, archive: Uint8Array, sums?: string): string => {
  const file = `node-v${version}-linux-x64.tar.gz`;
  vendor.routes.set(`/dist/v${version}/SHASUMS256.txt`, () =>
    bytesOf(
      `${'0'.repeat(64)}  node-v${version}-darwin-arm64.tar.gz\n${sums ?? `${sha256Of(archive)}  ${file}\n`}`,
    ),
  );
  vendor.routes.set(`/dist/v${version}/${file}`, () => new Response(archive));
  return `/dist/v${version}/${file}`;
};

const nodeArchive = (version: string, entries: Record<string, Entry>): Uint8Array =>
  tarball(`node-v${version}-linux-x64`, { 'bin/node': '#!node', ...entries });

// A Go release on the fake: the every-release list, and a download that redirects to `to`.
const serveGo = (
  version: string,
  archive: Uint8Array,
  { size = archive.byteLength, to = mirror }: { size?: number; to?: FakeVendor } = {},
): void => {
  const filename = `go${version}.linux-amd64.tar.gz`;
  const file = (os: string, arch: string, kind: string, sha256: string, bytes: number): object => ({
    filename: kind === 'source' ? `go${version}.src.tar.gz` : `go${version}.${os}-${arch}.tar.gz`,
    os,
    arch,
    version: `go${version}`,
    sha256,
    size: bytes,
    kind,
  });
  vendor.routes.set('/dl/?mode=json&include=all', () =>
    Response.json([
      {
        version: `go${version}`,
        stable: true,
        files: [
          file('', '', 'source', '1'.repeat(64), 10),
          file('darwin', 'arm64', 'archive', '2'.repeat(64), 10),
          file('linux', 'amd64', 'archive', sha256Of(archive), size),
        ],
      },
    ]),
  );
  vendor.routes.set(`/dl/${filename}`, redirectTo(`${to.origin}/go/${filename}`));
  to.routes.set(`/go/${filename}`, () => new Response(archive));
};

type RustComponent = 'rustc' | 'cargo' | 'rust-std' | 'clippy' | 'rustfmt';

/*
 * A Rust release on the fake: five component archives laid out as static.rust-lang.org lays them.
 * `extra` adds entries to a component's own folder, by path relative to it (so relative to the
 * install, once unpacked).
 */
const serveRust = (
  version: string,
  extra: Partial<Record<RustComponent, Record<string, Entry>>> = {},
): void => {
  const target = 'x86_64-unknown-linux-gnu';
  const components: Record<RustComponent, [string, Record<string, Entry>]> = {
    rustc: ['rustc', { 'bin/rustc': '#!rustc', [`lib/rustlib/${target}/bin/rust-lld`]: 'lld' }],
    cargo: ['cargo', { 'bin/cargo': '#!cargo' }],
    'rust-std': [`rust-std-${target}`, { [`lib/rustlib/${target}/lib/libstd.rlib`]: 'std' }],
    // the folders are `clippy-preview` and `rustfmt-preview` in the real archives (checked against 1.99.1)
    clippy: ['clippy-preview', { 'bin/cargo-clippy': '#!clippy', 'bin/clippy-driver': '#!driver' }],
    rustfmt: ['rustfmt-preview', { 'bin/rustfmt': '#!rustfmt', 'bin/cargo-fmt': '#!fmt' }],
  };
  for (const [name, [folder, files]] of Object.entries(components)) {
    const top = `${name}-${version}-${target}`;
    const entries: Record<string, Entry> = {
      components: folder,
      'install.sh': '#!/bin/sh\nexit 1\n',
      [`${folder}/manifest.in`]: 'file:bin/x\n',
    };
    const own = { ...files, ...extra[name as RustComponent] };
    for (const [path, entry] of Object.entries(own)) entries[`${folder}/${path}`] = entry;
    const archive = tarball(top, entries);
    vendor.routes.set(`/dist/${top}.tar.gz`, () => new Response(archive));
    vendor.routes.set(`/dist/${top}.tar.gz.sha256`, () =>
      bytesOf(`${sha256Of(archive)}  ${top}.tar.gz\n`),
    );
  }
  // sccache's GitHub release: its .sha256 holds the bare digest, with no file name
  const sccacheTop = `sccache-v${SCCACHE_VERSION}-x86_64-unknown-linux-musl`;
  const sccache = tarball(sccacheTop, {
    sccache: '#!sccache',
    LICENSE: 'license',
    'README.md': 'readme',
  });
  const release = `/mozilla/sccache/releases/download/v${SCCACHE_VERSION}/${sccacheTop}.tar.gz`;
  vendor.routes.set(release, () => new Response(sccache));
  vendor.routes.set(`${release}.sha256`, () => bytesOf(sha256Of(sccache)));
};

// A python-build-standalone release on the fake: github.com's download paths redirect to the mirror.
const servePython = (python: string, tag: string): void => {
  const file = `cpython-${python}+${tag}-x86_64-unknown-linux-gnu-install_only.tar.gz`;
  const archive = tarball('python', {
    'bin/python3.13': '#!python',
    'bin/python3': { link: 'python3.13' },
    'lib/python3.13/os.py': '',
  });
  const release = `/astral-sh/python-build-standalone/releases/download/${tag}`;
  vendor.routes.set(`${release}/SHA256SUMS`, redirectTo(`${mirror.origin}/sums`));
  mirror.routes.set('/sums', () =>
    bytesOf(
      `${'3'.repeat(64)}  cpython-${python}+${tag}-aarch64-apple-darwin-install_only.tar.gz\n${sha256Of(archive)}  ${file}\n`,
    ),
  );
  vendor.routes.set(`${release}/${encodeURIComponent(file)}`, redirectTo(`${mirror.origin}/asset`));
  mirror.routes.set('/asset', () => new Response(archive));
};

const stagingEntries = (): Array<string> =>
  existsSync(stagingPath(root)) ? readdirSync(stagingPath(root)) : [];

const refusal = async (work: Promise<unknown>): Promise<ToolchainsError> => {
  const error = await work.then(
    () => null,
    (thrown: unknown) => thrown,
  );
  if (!(error instanceof ToolchainsError))
    throw new Error(`expected a ToolchainsError, got ${String(error)}`);
  return error;
};

const STALL_LIMITS: UnpackLimits = { ...UNPACK_LIMITS, ms: 200 };

// Runs `work` with a stand-in `tool` first on PATH that never finishes, except for the arguments
// `passFirstArg` names, which go to the real one.
const withStalledTool = async (
  tool: string,
  passFirstArg: string | null,
  work: () => Promise<void>,
): Promise<void> => {
  const real = Bun.which(tool) ?? `/usr/bin/${tool}`;
  const bin = mkdtempSync(join(root, 'stall-'));
  const passThrough =
    passFirstArg === null ? '' : `if [ "$1" = "${passFirstArg}" ]; then exec ${real} "$@"; fi\n`;
  writeFileSync(join(bin, tool), `#!/bin/sh\n${passThrough}exec sleep 600\n`, { mode: 0o755 });
  const path = process.env['PATH'];
  process.env['PATH'] = `${bin}:${path ?? ''}`;
  try {
    await work();
  } finally {
    process.env['PATH'] = path;
  }
};

describe('a good install', () => {
  /*
   * Bug caught, one per row (High): a vendor's checksum format or archive layout misread (the
   * wrong line of a sums file, Go's JSON entry for another platform, a Python asset's encoded `+`),
   * a redirect the definition lists not followed, Rust's components not merged into one prefix or
   * their install.sh, components file and manifest.in left in it, a tree left writable, or a pin
   * that does not record what was verified or how much disk the install takes (the settings page
   * sums the pins, and an empty size reads as a free install).
   */
  test.each<[string, () => ToolchainDefinition, string, () => void, Array<string>, Array<string>]>([
    [
      'Node from SHASUMS256.txt',
      nodeOf,
      '1.2.3',
      () => serveNode('1.2.3', nodeArchive('1.2.3', { 'lib/node_modules/npm/x.js': '' })),
      ['bin/node', 'lib/node_modules/npm/x.js'],
      [],
    ],
    [
      "Go from go.dev's JSON, downloaded through its redirect",
      goOf,
      '1.27.3',
      () => serveGo('1.27.3', tarball('go', { 'bin/go': '#!go', VERSION: 'go1.27.3' })),
      ['bin/go', 'VERSION'],
      [],
    ],
    [
      'Rust as five components and sccache, each with its .sha256',
      rustOf,
      '1.99.1',
      () => serveRust('1.99.1'),
      [
        'bin/rustc',
        'bin/cargo',
        'lib/rustlib/x86_64-unknown-linux-gnu/bin/rust-lld',
        'lib/rustlib/x86_64-unknown-linux-gnu/lib/libstd.rlib',
        'bin/sccache',
        'bin/cargo-clippy',
        'bin/clippy-driver',
        'bin/rustfmt',
        'bin/cargo-fmt',
      ],
      [
        'manifest.in',
        'install.sh',
        'components',
        'rustc',
        'cargo',
        'clippy-preview',
        'rustfmt-preview',
        'bin/LICENSE',
        'bin/README.md',
      ],
    ],
    [
      "Python from a release's SHA256SUMS",
      pythonOf,
      '3.13.9+20260101',
      () => servePython('3.13.9', '20260101'),
      ['bin/python3.13', 'bin/python3', 'lib/python3.13/os.py'],
      [],
    ],
  ])('%s', async (_name, definitionOf, version, serve, present, absent) => {
    serve();
    const definition = definitionOf();
    const installed = await createInstaller({ root }).install(definition, version);

    expect(installed.path).toBe(installPath(root, definition.name, version));
    for (const path of present) expect(existsSync(join(installed.path, path))).toBe(true);
    for (const path of absent) expect(existsSync(join(installed.path, path))).toBe(false);
    expect(lstatSync(installed.path).mode & 0o777).toBe(0o555);
    expect(lstatSync(join(installed.path, present[0] ?? '')).mode & 0o222).toBe(0);
    const again = createInstaller({ root }).installed(definition, version);
    expect(again?.pin).toEqual(installed.pin);
    expect(installed.pin.archives.length).toBe(definition.name === 'rust' ? 6 : 1);
    for (const archive of installed.pin.archives) {
      expect(archive.algorithm).toBe('sha256');
      expect(archive.digest).toMatch(/^[0-9a-f]{64}$/);
    }
    // at least one block per file the row lists
    expect(installed.pin.diskBytes).toBeGreaterThanOrEqual(present.length * 512);
    expect(stagingEntries()).toEqual([]);
  });
});

describe('an install made before its definition carried another archive', () => {
  // Bug caught (High, data integrity of the cache): a Rust install made before sccache, or before
  // clippy and rustfmt, were carried stays without them for good, since an install in the cache is
  // answered as it is, so an existing project never gets them until the owner removes the files.
  // Each row is an install as an earlier hub shipped it: the archive indexes it held (the release
  // lists rustc, cargo, rust-std, clippy, rustfmt, sccache), and the archive whose route then serves
  // bytes its .sha256 does not name.
  test.each<[string, number[], string]>([
    [
      'before sccache: rustc, cargo and rust-std only',
      [0, 1, 2],
      `/mozilla/sccache/releases/download/v${SCCACHE_VERSION}/sccache-v${SCCACHE_VERSION}-x86_64-unknown-linux-musl.tar.gz`,
    ],
    [
      'before clippy and rustfmt: with sccache',
      [0, 1, 2, 5],
      '/dist/rustfmt-1.99.1-x86_64-unknown-linux-gnu.tar.gz',
    ],
  ])(
    'gains the missing archives in place, verified, pinned and read-only, and a bad digest leaves it as it was, %s',
    async (_name, held, tamperedRoute) => {
      serveRust('1.99.1');
      const completing = rustOf();
      // nothing required of an install, as it was before the files were carried
      const { requires: _requires, ...withoutRequires } = completing;
      const before: ToolchainDefinition = {
        ...withoutRequires,
        release: async (version, get) => {
          const archives = await completing.release(version, get);
          return held.map((index) => archives[index] as Archive);
        },
      };
      const old = await createInstaller({ root }).install(before, '1.99.1');
      expect(existsSync(join(old.path, 'bin', 'cargo-clippy'))).toBe(false);
      expect(existsSync(join(old.path, 'bin', 'rustfmt'))).toBe(false);
      expect(old.pin.archives.length).toBe(held.length);

      // that download now serves other bytes than its .sha256 names
      const served = vendor.routes.get(tamperedRoute);
      vendor.routes.set(tamperedRoute, () => new Response(tarball('other', { x: 'other' })));
      const refused = await createInstaller({ root }).install(completing, '1.99.1');
      expect(refused.pin.archives.length).toBe(held.length);
      expect(existsSync(join(old.path, 'bin', 'cargo-clippy'))).toBe(false);
      expect(existsSync(join(old.path, 'bin', 'rustfmt'))).toBe(false);
      expect(lstatSync(old.path).mode & 0o777).toBe(0o555);

      if (served !== undefined) vendor.routes.set(tamperedRoute, served);
      const completed = await createInstaller({ root }).install(completing, '1.99.1');
      expect(readFileSync(join(completed.path, 'bin', 'sccache'), 'utf8')).toBe('#!sccache');
      expect(readFileSync(join(completed.path, 'bin', 'cargo-clippy'), 'utf8')).toBe('#!clippy');
      expect(readFileSync(join(completed.path, 'bin', 'clippy-driver'), 'utf8')).toBe('#!driver');
      expect(readFileSync(join(completed.path, 'bin', 'rustfmt'), 'utf8')).toBe('#!rustfmt');
      expect(readFileSync(join(completed.path, 'bin', 'cargo-fmt'), 'utf8')).toBe('#!fmt');
      expect(existsSync(join(completed.path, 'bin', 'LICENSE'))).toBe(false);
      expect(existsSync(join(completed.path, 'manifest.in'))).toBe(false);
      expect(completed.pin.archives.length).toBe(6);
      expect(completed.pin.installedAt).toBe(old.pin.installedAt);
      expect(createInstaller({ root }).installed(completing, '1.99.1')?.pin).toEqual(completed.pin);
      expect(lstatSync(completed.path).mode & 0o777).toBe(0o555);
      expect(lstatSync(join(completed.path, 'bin')).mode & 0o222).toBe(0);
      expect(lstatSync(join(completed.path, 'bin', 'rustfmt')).mode & 0o222).toBe(0);
      expect(lstatSync(join(completed.path, '.install.json')).mode & 0o222).toBe(0);
      expect(stagingEntries()).toEqual([]);
    },
  );
});

// Bug caught (High, data integrity of the cache): archives that collide when merged left the first
// one's files in the install with no pin entry, so every later launch refused them as already there
// and the install could never gain clippy or rustfmt.
test('a merge that fails midway takes back what it merged, so the next launch can complete', async () => {
  serveRust('1.99.1');
  const completing = rustOf();
  const { requires: _requires, ...withoutRequires } = completing;
  const before: ToolchainDefinition = {
    ...withoutRequires,
    release: async (version, get) => (await completing.release(version, get)).slice(0, 3),
  };
  const old = await createInstaller({ root }).install(before, '1.99.1');
  const colliding: ToolchainDefinition = {
    ...completing,
    release: async (version, get) => {
      const archives = await completing.release(version, get);
      return [...archives.slice(0, 3), archives[3] as Archive, archives[3] as Archive];
    },
  };

  const refused = await createInstaller({ root }).install(colliding, '1.99.1');
  expect(refused.pin.archives.length).toBe(3);
  expect(existsSync(join(old.path, 'bin', 'cargo-clippy'))).toBe(false);
  expect(lstatSync(old.path).mode & 0o777).toBe(0o555);

  const completed = await createInstaller({ root }).install(completing, '1.99.1');
  expect(completed.pin.archives.length).toBe(6);
  expect(readFileSync(join(completed.path, 'bin', 'cargo-clippy'), 'utf8')).toBe('#!clippy');
  expect(stagingEntries()).toEqual([]);
});

describe('an unverifiable download', () => {
  /*
   * Bug caught, one per row (High): an archive installed although its hash differs from the
   * vendor's (a tampered or corrupt download runs in every sandbox), installed or even downloaded
   * when the vendor publishes no checksum for it, or installed at a length other than the vendor
   * lists; and any of them leaving a folder at the install's path or in staging, or failing under
   * a code that does not say which (the settings page names a checksum mismatch apart).
   */
  test.each<[string, () => ToolchainDefinition, string, () => void, string, ToolchainsErrorCode]>([
    [
      'a checksum that does not match',
      nodeOf,
      '1.2.3',
      () => {
        serveNode(
          '1.2.3',
          nodeArchive('1.2.3', {}),
          `${'f'.repeat(64)}  node-v1.2.3-linux-x64.tar.gz\n`,
        );
      },
      'does not match',
      'checksumMismatch',
    ],
    [
      'no checksum for the archive',
      nodeOf,
      '1.2.3',
      () => {
        serveNode('1.2.3', nodeArchive('1.2.3', {}), '');
      },
      'publishes no sha256',
      'unverifiable',
    ],
    [
      'a length other than the vendor lists',
      goOf,
      '1.27.3',
      () => {
        const archive = tarball('go', { 'bin/go': '#!go' });
        serveGo('1.27.3', archive, { size: archive.byteLength + 1 });
      },
      'go.dev lists',
      'unverifiable',
    ],
  ])('%s refuses and leaves nothing', async (_name, definitionOf, version, serve, says, code) => {
    serve();
    const definition = definitionOf();
    const error = await refusal(createInstaller({ root }).install(definition, version));

    expect(error.code).toBe(code);
    expect(error.message).toContain(says);
    expect(existsSync(installPath(root, definition.name, version))).toBe(false);
    expect(stagingEntries()).toEqual([]);
    if (says === 'publishes no sha256') {
      expect(vendor.hits('/dist/v1.2.3/node-v1.2.3-linux-x64.tar.gz')).toBe(0);
    }
  });
});

// Bug caught (High): a redirect to a host the definition does not list followed, so whoever
// answers for a vendor's host can serve the archive from anywhere.
test('a redirect to a host the definition does not list refuses', async () => {
  serveGo('1.27.3', tarball('go', { 'bin/go': '#!go' }), { to: stranger });
  const error = await refusal(createInstaller({ root }).install(goOf(), '1.27.3'));

  expect(error.code).toBe('hostRefused');
  expect(error.message).toContain(stranger.origin);
  expect(stranger.seen).toEqual([]);
  expect(existsSync(installPath(root, 'go', '1.27.3'))).toBe(false);
  expect(stagingEntries()).toEqual([]);
});

describe('a hostile archive', () => {
  /*
   * Bug caught, one per row (High): a tree that holds something an agent's sandbox or the hub's
   * container must never see from a download installed, or any of it left behind: a member that
   * climbs out of the folder with `..`; a symlink that is absolute, that climbs out, or that climbs
   * out only by following another symlink (`d -> .` then `e -> d/..`, whose own text stays inside,
   * so a check of the link's text alone passes it); a fifo; a setuid, a setgid or a world-writable
   * file (tar strips all three unless told to keep the archive's modes, so the archive would pass
   * silently); an archive's own .install.json standing in for the hub's pin; a folder the hub
   * cannot list, failing as a raw EACCES that names the staging folder instead of a refusal; a
   * hard link, whose other name the freeze would chmod wherever it is.
   */
  test.each<[string, Record<string, Entry>, Record<string, string>, string]>([
    [
      'a member that climbs out with ..',
      { escape: 'x' },
      { 'node-v1.2.3-linux-x64/escape': 'node-v1.2.3-linux-x64/../../escape' },
      'refused by tar',
    ],
    [
      'an absolute symlink',
      { 'lib/abs': { link: '/etc/passwd' } },
      {},
      'lib/abs is a symlink that leads outside',
    ],
    [
      'a symlink that climbs out',
      { 'lib/rel': { link: '../../..' } },
      {},
      'lib/rel is a symlink that leads outside',
    ],
    [
      'a symlink that climbs out through another',
      { d: { link: '.' }, e: { link: 'd/..' } },
      {},
      'e is a symlink that leads outside',
    ],
    ['a fifo', { 'lib/pipe': 'fifo' }, {}, 'lib/pipe is a fifo'],
    [
      'a setuid file',
      { 'bin/su': { mode: 0o4755, text: 'x' } },
      {},
      'bin/su has a setuid or setgid bit',
    ],
    [
      'a setgid file',
      { 'bin/sg': { mode: 0o2755, text: 'x' } },
      {},
      'bin/sg has a setuid or setgid bit',
    ],
    [
      'a world-writable file',
      { 'lib/open': { mode: 0o777, text: 'x' } },
      {},
      'lib/open is world-writable',
    ],
    ['its own .install.json', { '.install.json': '{}' }, {}, 'holds a .install.json of its own'],
    [
      'a folder the hub cannot read',
      { 'lib/locked': { folder: 0o000 } },
      {},
      'lib/locked is a folder the hub cannot read',
    ],
    [
      'a hard link',
      { 'lib/twin': { hardLink: 'bin/node' } },
      {},
      'lib/twin is a hard link (one file with 2 names)',
    ],
  ])('%s refuses and leaves nothing', async (_name, entries, rename, says) => {
    serveNode(
      '1.2.3',
      tarball('node-v1.2.3-linux-x64', { 'bin/node': '#!node', ...entries }, rename),
    );
    const error = await refusal(createInstaller({ root }).install(nodeOf(), '1.2.3'));

    expect(error.code).toBe('archiveRefused');
    expect(error.message).toContain(says);
    expect(error.message).not.toContain(root);
    expect(existsSync(installPath(root, 'node', '1.2.3'))).toBe(false);
    expect(stagingEntries()).toEqual([]);
  });
});

/*
 * Bug caught, one per row (High): an unpack that runs past its time or its byte cap left running,
 * so a gzip bomb fills the shared volume or a stalled tar holds the install's lock for good, or
 * stopped with tar still writing into a staging folder that is being deleted. The stall is a
 * stand-in tar that never finishes (the tests below); the byte cap's row lowers its limit, so it
 * writes little: 1 MiB of zeros gzips to about a kilobyte.
 */
test.each<[string, UnpackLimits, string]>([
  [
    'an unpack past its byte cap',
    { ...UNPACK_LIMITS, floorBytes: 0 },
    'bytes, 10 times its download; tar was stopped',
  ],
])('%s refuses and leaves nothing', async (_name, unpackLimits, says) => {
  serveNode('1.2.3', nodeArchive('1.2.3', { 'lib/zeros': '\0'.repeat(1024 * 1024) }));
  const error = await refusal(createInstaller({ root, unpackLimits }).install(nodeOf(), '1.2.3'));

  expect(error.code).toBe('archiveRefused');
  expect(error.message).toContain(says);
  expect(existsSync(installPath(root, 'node', '1.2.3'))).toBe(false);
  expect(stagingEntries()).toEqual([]);
});

test('a tar that never finishes is killed at the unpack time limit and leaves nothing', async () => {
  serveNode('1.2.3', nodeArchive('1.2.3', { 'lib/zeros': '\0'.repeat(1024) }));
  await withStalledTool('tar', null, async () => {
    const error = await refusal(
      createInstaller({ root, unpackLimits: STALL_LIMITS }).install(nodeOf(), '1.2.3'),
    );

    expect(error.code).toBe('archiveRefused');
    expect(error.message).toContain('took longer than 0.2 s to unpack; tar was stopped');
    expect(existsSync(installPath(root, 'node', '1.2.3'))).toBe(false);
    expect(stagingEntries()).toEqual([]);
  });
});

describe('a hostile release of several archives', () => {
  /*
   * Bug caught, one per row (High): an archive written through a link an earlier archive of the
   * same release left, so a hostile or intercepted release writes anywhere the hub may (its
   * checksums come from the same host, so they prove integrity, not authenticity). tar guards only
   * links it made in the same run, and a check that runs after every archive is in comes after the
   * write. One row per step that stops it: the check of each archive's own folder before anything
   * else unpacks (a link out, then a write through it: the reproduction a reviewer ran); the merge,
   * which must not write through a link that only leads out once the archives are side by side
   * (`a -> .` in one, `b -> a/../..` in the next, nothing to follow in its own folder); and the check
   * of the merged whole, which must refuse that link even when nothing writes through it.
   */
  let outside: string;

  beforeEach(() => {
    outside = mkdtempSync(join(tmpdir(), 'toolchains-outside-'));
  });

  afterEach(async () => {
    await forceRemove(outside);
  });

  // from the install's tree, <root>/.staging/<stage>/tree: four folders up is the scratch folder
  // root and outside share
  const outOfTree = (): string => `a/../../../../${basename(outside)}`;

  test.each<[string, () => Partial<Record<RustComponent, Record<string, Entry>>>, string]>([
    [
      'a link out in one archive, written through by the next',
      () => ({
        rustc: { escape: { link: outside } },
        cargo: { 'escape/.gitconfig': '[core]\n\tfsmonitor = touch /tmp/pwned\n' },
      }),
      'escape is a symlink that leads outside the install',
    ],
    [
      'a link that leads out only beside another archive, written through by a third',
      () => ({
        rustc: { a: { link: '.' } },
        cargo: { b: { link: outOfTree() } },
        'rust-std': { 'b/.gitconfig': '[core]\n\tfsmonitor = touch /tmp/pwned\n' },
      }),
      "Rust's archives were refused: b is in more than one of them",
    ],
    [
      'a link that leads out only beside another archive',
      () => ({ rustc: { a: { link: '.' } }, cargo: { b: { link: outOfTree() } } }),
      'b is a symlink that leads outside the install',
    ],
  ])('%s refuses and writes nothing outside', async (_name, extra, says) => {
    serveRust('1.99.1', extra());
    const error = await refusal(createInstaller({ root }).install(rustOf(), '1.99.1'));

    expect(error.code).toBe('archiveRefused');
    expect(error.message).toContain(says);
    expect(readdirSync(outside)).toEqual([]);
    expect(existsSync(installPath(root, 'rust', '1.99.1'))).toBe(false);
    expect(stagingEntries()).toEqual([]);
  });
});

// Bug caught (High): two first uses of one version downloading and unpacking it twice, racing
// each other's rename; or an install already in place downloaded again.
test('two installs of one version share one download, and a third downloads nothing', async () => {
  const path = serveNode('1.2.3', nodeArchive('1.2.3', {}));
  const installer = createInstaller({ root });
  const [first, second] = await Promise.all([
    installer.install(nodeOf(), '1.2.3'),
    installer.install(nodeOf(), '1.2.3'),
  ]);
  await installer.install(nodeOf(), '1.2.3');

  expect(second).toEqual(first);
  expect(vendor.hits(path)).toBe(1);
  expect(vendor.hits('/dist/v1.2.3/SHASUMS256.txt')).toBe(1);
  expect(stagingEntries()).toEqual([]);
});

// Bug caught (High): an install a crash interrupted left in staging for good, filling the volume,
// or a read-only folder in it (an archive's 0555 folder) stopping the sweep; or the sweep reaching
// an install.
test('the sweep deletes leftover staging folders, read-only ones too, and no install', async () => {
  serveNode('1.2.3', nodeArchive('1.2.3', {}));
  const installer = createInstaller({ root });
  const installed = await installer.install(nodeOf(), '1.2.3');
  const locked = join(stagingPath(root), 'node-1.2.4-abc123', 'tree', 'locked');
  mkdirSync(locked, { recursive: true });
  writeFileSync(join(locked, 'file'), 'x');
  chmodSync(locked, 0o555);

  expect(await installer.sweepStaging()).toBe(1);
  expect(stagingEntries()).toEqual([]);
  expect(installer.installed(nodeOf(), '1.2.3')?.path).toBe(installed.path);
});

// Bug caught (High): a removal that cannot delete the read-only install, deletes another version,
// or leaves the removed tree in staging.
test('removing a version deletes that version only', async () => {
  serveNode('1.2.3', nodeArchive('1.2.3', {}));
  serveNode('1.2.4', nodeArchive('1.2.4', {}));
  const installer = createInstaller({ root });
  await installer.install(nodeOf(), '1.2.3');
  const kept = await installer.install(nodeOf(), '1.2.4');

  expect(await installer.remove(nodeOf(), '1.2.3')).toBe(true);
  expect(existsSync(installPath(root, 'node', '1.2.3'))).toBe(false);
  expect(installer.installed(nodeOf(), '1.2.4')).toEqual(kept);
  expect(existsSync(join(kept.path, 'bin/node'))).toBe(true);
  expect(stagingEntries()).toEqual([]);
  expect(await installer.remove(nodeOf(), '1.2.3')).toBe(false);
});

/*
 * Playwright, the kit of three downloads (a sha512-verified npm tarball, a zip pinned by sha256,
 * two font archives) that installs as one tree. The fixtures are the real layout in miniature:
 * the zip's top folder is chrome-headless-shell-linux64, the fonts are a tarball and a zip with a
 * member folder. `release` overrides what the definition's row pins, to make a pin lie.
 */
const SHELL_TOP = 'chrome-headless-shell-linux64';

const goodShell: Array<[string, ZipItem]> = [
  [`${SHELL_TOP}/`, ''],
  [`${SHELL_TOP}/chrome-headless-shell`, { text: '#!shell', mode: 0o755 }],
  [`${SHELL_TOP}/icudtl.dat`, 'icu'],
];

const sha512Integrity = (bytes: Uint8Array): string =>
  `sha512-${Buffer.from(new Bun.CryptoHasher('sha512').update(bytes).digest()).toString('base64')}`;

const servePlaywright = ({
  shell = zipball(goodShell),
  integrity,
  release = {},
}: {
  shell?: Uint8Array;
  // what the registry lists: left out, the tarball's real one; null, none
  integrity?: string | null;
  release?: Partial<{
    shellSha256: string;
    shellBytes: number;
    ffmpegSha256: string;
    ffmpegBytes: number;
  }>;
} = {}): ToolchainDefinition => {
  const ffmpeg = zipball([
    ['ffmpeg-linux', { text: '#!ffmpeg', mode: 0o755 }],
    ['COPYING.LGPLv2.1', 'lgpl'],
  ]);
  const core = tarball('package', {
    'cli.js': '#!/usr/bin/env node',
    'index.mjs': 'export {}',
    'browsers.json': '{}',
  });
  const liberation = tarball('liberation-fonts-ttf-2.1.5', {
    'LiberationSans-Regular.ttf': 'sans',
    LICENSE: 'ofl',
  });
  const dejavu = zipball([
    ['dejavu-sans-ttf-2.37/ttf/', ''],
    ['dejavu-sans-ttf-2.37/ttf/DejaVuSans.ttf', 'dejavu'],
    ['dejavu-sans-ttf-2.37/README.md', 'not wanted'],
  ]);
  vendor.routes.set('/playwright-core/1.65.0', () =>
    Response.json({
      version: '1.65.0',
      dist: integrity === null ? {} : { integrity: integrity ?? sha512Integrity(core) },
    }),
  );
  vendor.routes.set('/playwright-core/-/playwright-core-1.65.0.tgz', () => new Response(core));
  vendor.routes.set(
    '/builds/cft/158.0.0.0/linux64/chrome-headless-shell-linux64.zip',
    redirectTo(`${mirror.origin}/cft/shell.zip`),
  );
  mirror.routes.set('/cft/shell.zip', () => new Response(shell));
  vendor.routes.set('/builds/ffmpeg/1013/ffmpeg-linux.zip', () => new Response(ffmpeg));
  vendor.routes.set('/fonts/liberation.tgz', redirectTo(`${mirror.origin}/fonts/liberation.tgz`));
  mirror.routes.set('/fonts/liberation.tgz', () => new Response(liberation));
  vendor.routes.set('/fonts/dejavu.zip', redirectTo(`${mirror.origin}/fonts/dejavu.zip`));
  mirror.routes.set('/fonts/dejavu.zip', () => new Response(dejavu));
  return createPlaywrightDefinition({
    hosts: {
      npm: vendor.origin,
      cdn: vendor.origin,
      github: vendor.origin,
      storage: mirror.origin,
      files: mirror.origin,
      assets: mirror.origin,
    },
    releases: {
      '1.65.0': {
        chromium: '158.0.0.0',
        revision: '1254',
        shellSha256: sha256Of(shell),
        shellBytes: shell.length,
        ffmpegRevision: '1013',
        ffmpegSha256: sha256Of(ffmpeg),
        ffmpegBytes: ffmpeg.length,
        ...release,
      },
    },
    fonts: [
      {
        path: ({ github }) => `${github}/fonts/liberation.tgz`,
        sha256: sha256Of(liberation),
        bytes: liberation.length,
        kind: 'tar.gz',
        strip: 1,
        member: null,
        into: 'fonts/liberation',
      },
      {
        path: ({ github }) => `${github}/fonts/dejavu.zip`,
        sha256: sha256Of(dejavu),
        bytes: dejavu.length,
        kind: 'zip',
        strip: 2,
        member: 'dejavu-sans-ttf-2.37/ttf',
        into: 'fonts/dejavu',
      },
    ],
  });
};

// Bug caught (High): the kit assembled wrong, so every sandbox that picks Playwright gets a
// browser Playwright cannot find (it looks for chromium_headless_shell-<revision>/chrome-headless-shell-linux64
// under PLAYWRIGHT_BROWSERS_PATH), fonts fonts.conf does not reach, a launcher that is not
// executable, a zip member outside the font folder unpacked, or a pin that does not say which
// digest each archive matched (sha512 for npm's tarball, sha256 for the others).
test('Playwright installs as one tree: core, browser where Playwright looks, fonts, launcher', async () => {
  const definition = servePlaywright();
  const installed = await createInstaller({ root }).install(definition, '1.65.0');
  const at = (path: string): string => join(installed.path, path);
  const browser = `browsers/chromium_headless_shell-1254/${SHELL_TOP}`;

  for (const path of [
    'core/cli.js',
    'core/index.mjs',
    `${browser}/chrome-headless-shell`,
    `${browser}/icudtl.dat`,
    'browsers/ffmpeg-1013/ffmpeg-linux',
    'fonts/liberation/LiberationSans-Regular.ttf',
    'fonts/dejavu/DejaVuSans.ttf',
    'fonts/fonts.conf',
    'bin/playwright',
  ]) {
    expect(existsSync(at(path))).toBe(true);
  }
  for (const path of ['fonts/dejavu/README.md', 'core/package']) {
    expect(existsSync(at(path))).toBe(false);
  }
  // executable, and read-only like the rest of the tree
  for (const path of [
    'bin/playwright',
    `${browser}/chrome-headless-shell`,
    'browsers/ffmpeg-1013/ffmpeg-linux',
  ]) {
    expect(lstatSync(at(path)).mode & 0o777).toBe(0o555);
  }
  expect(readFileSync(at('bin/playwright'), 'utf8')).toContain('core/cli.js');
  expect(installed.pin.archives.map(({ algorithm }) => algorithm)).toEqual([
    'sha512',
    'sha256',
    'sha256',
    'sha256',
    'sha256',
  ]);
  expect(installed.pin.archives[0]?.digest).toMatch(/^[0-9a-f]{128}$/);
  expect(stagingEntries()).toEqual([]);
});

test('High: a Playwright kit installed before ffmpeg is completed with it, so no recording fails on an old install', async () => {
  const definition = servePlaywright();
  const withoutFfmpeg: ToolchainDefinition = {
    ...definition,
    release: async (version, get) =>
      (await definition.release(version, get)).filter(({ into }) => !into.includes('ffmpeg')),
  };
  const before = await createInstaller({ root }).install(withoutFfmpeg, '1.65.0');
  expect(existsSync(join(before.path, 'browsers/ffmpeg-1013/ffmpeg-linux'))).toBe(false);

  const after = await createInstaller({ root }).install(definition, '1.65.0');

  expect(existsSync(join(after.path, 'browsers/ffmpeg-1013/ffmpeg-linux'))).toBe(true);
  expect(
    existsSync(join(after.path, `browsers/chromium_headless_shell-1254/${SHELL_TOP}/icudtl.dat`)),
  ).toBe(true);
  expect(after.pin.archives).toHaveLength(5);
});

// Bug caught (High): a pin written before sha512 existed (`sha256` where the new one has
// `algorithm` and `digest`) no longer read, so every install already in the cache fails as
// notHubInstall and every project that picks one stops launching with it.
test('an install whose pin was written before sha512 archives is still an install', async () => {
  serveNode('1.2.3', nodeArchive('1.2.3', {}));
  const installer = createInstaller({ root });
  const installed = await installer.install(nodeOf(), '1.2.3');
  const [archive] = installed.pin.archives;
  const legacy = {
    ...installed.pin,
    archives: [{ url: archive?.url, sha256: archive?.digest, bytes: archive?.bytes }],
  };
  chmodSync(installed.path, 0o755);
  chmodSync(join(installed.path, '.install.json'), 0o644);
  writeFileSync(join(installed.path, '.install.json'), JSON.stringify(legacy));

  expect(createInstaller({ root }).installed(nodeOf(), '1.2.3')?.pin.archives).toEqual(
    installed.pin.archives,
  );
});

describe('a Playwright release that cannot be verified', () => {
  /*
   * Bug caught, one per row (High): the kit installed, or even downloaded, although one of its
   * pieces cannot be shown to be what its vendor published: the npm tarball when the registry's
   * sha512 is not its (or lists none, or one of the wrong length), the browser zip when the
   * definition's pinned sha256 (or one of the wrong digit count) or length is not its (Google
   * publishes no checksum for it, so the pin is all there is), or a version the definition holds no pin for, which the registry would still
   * serve; and any of them leaving a folder at the install's path or in staging.
   */
  test.each<[string, () => ToolchainDefinition, string, string, ToolchainsErrorCode]>([
    [
      "a registry sha512 that is not the tarball's",
      () => servePlaywright({ integrity: sha512Integrity(new TextEncoder().encode('other')) }),
      '1.65.0',
      'does not match',
      'checksumMismatch',
    ],
    [
      'a registry that lists no sha512',
      () => servePlaywright({ integrity: null }),
      '1.65.0',
      'publishes no sha512',
      'unverifiable',
    ],
    [
      'a registry sha512 of the wrong length',
      () => servePlaywright({ integrity: 'sha512-AAAA' }),
      '1.65.0',
      'publishes no sha512',
      'unverifiable',
    ],
    [
      "a pinned browser sha256 that is not the zip's",
      () => servePlaywright({ release: { shellSha256: 'f'.repeat(64) } }),
      '1.65.0',
      'does not match',
      'checksumMismatch',
    ],
    [
      'a pinned browser sha256 of the wrong length',
      () => servePlaywright({ release: { shellSha256: 'f'.repeat(63) } }),
      '1.65.0',
      'has no sha256 from',
      'unverifiable',
    ],
    [
      "a pinned browser length that is not the zip's",
      () => servePlaywright({ release: { shellBytes: zipball(goodShell).length + 1 } }),
      '1.65.0',
      'lists',
      'unverifiable',
    ],
    [
      "a pinned ffmpeg sha256 that is not the zip's",
      () => servePlaywright({ release: { ffmpegSha256: 'f'.repeat(64) } }),
      '1.65.0',
      'does not match',
      'checksumMismatch',
    ],
    [
      'a version the definition holds no pin for',
      () => servePlaywright(),
      '1.64.0',
      'carries no Playwright 1.64.0',
      'versionNotFound',
    ],
  ])('%s refuses and leaves nothing', async (_name, definitionOf, version, says, code) => {
    const definition = definitionOf();
    const error = await refusal(createInstaller({ root }).install(definition, version));

    expect(error.code).toBe(code);
    expect(error.message).toContain(says);
    expect(existsSync(installPath(root, 'playwright', version))).toBe(false);
    expect(stagingEntries()).toEqual([]);
    if (says === 'publishes no sha512' || code === 'versionNotFound') {
      expect(vendor.hits('/playwright-core/-/playwright-core-1.65.0.tgz')).toBe(0);
    }
  });
});

describe('a hostile zip', () => {
  /*
   * Bug caught, one per row (High): the hub's own zip reader (zip.ts), which has no tar behind it,
   * installing what a zip can say that no checksum catches when the zip is a vendor's to change
   * (the pin proves integrity, not authenticity): a name that climbs out of the folder or is
   * absolute, a symlink (a zip holds files only), a setuid file (the mode is kept so the tree walk
   * can see it), a path twice (the second silently replacing the first), a file longer than its
   * header says (a bomb under a small declared size), a file whose CRC-32 is not its header's, and
   * a zip that unpacks to more than its cap. Each leaves nothing at the install's path or in
   * staging.
   */
  const big = '\0'.repeat(1024 * 1024);
  // a row's last cell is its unpack limits, null for the real ones (bun passes a row's missing cells a done callback)
  test.each<[string, Array<[string, ZipItem]>, string, UnpackLimits | null]>([
    [
      'a name that climbs out with ..',
      [[`${SHELL_TOP}/../../escape`, 'x']],
      'is not a path inside the install',
      null,
    ],
    ['an absolute name', [['/etc/cron.d/x', 'x']], 'is not a path inside the install', null],
    ['a symlink', [[`${SHELL_TOP}/link`, { link: '/etc/passwd' }]], 'a zip holds files only', null],
    [
      'a setuid file',
      [[`${SHELL_TOP}/su`, { text: 'x', mode: 0o4755 }]],
      'su has a setuid or setgid bit',
      null,
    ],
    [
      'a path twice',
      [
        [`${SHELL_TOP}/a`, 'x'],
        [`${SHELL_TOP}/a`, 'y'],
      ],
      'is in the archive more than once',
      null,
    ],
    [
      'a file longer than its header says',
      [[`${SHELL_TOP}/long`, { text: 'abcdef', size: 3 }]],
      'is longer than the 3 bytes it declares',
      null,
    ],
    [
      'a file whose CRC-32 is not its header',
      [[`${SHELL_TOP}/bad`, { text: 'abcdef', crc: 1 }]],
      'does not match its CRC-32',
      null,
    ],
    [
      'a zip past its byte cap',
      [[`${SHELL_TOP}/zeros`, big]],
      'unpacks to more than',
      { ...UNPACK_LIMITS, floorBytes: 0 },
    ],
  ])('%s refuses and leaves nothing', async (_name, items, says, unpackLimits) => {
    const definition = servePlaywright({ shell: zipball(items) });
    const error = await refusal(
      createInstaller({ root, ...(unpackLimits === null ? {} : { unpackLimits }) }).install(
        definition,
        '1.65.0',
      ),
    );

    expect(error.code).toBe('archiveRefused');
    expect(error.message).toContain(says);
    expect(error.message).not.toContain(root);
    expect(existsSync(installPath(root, 'playwright', '1.65.0'))).toBe(false);
    expect(stagingEntries()).toEqual([]);
  });
});

/*
 * The media toolchains. Fixtures are the real layouts in miniature: Blender's `.tar.xz` has one
 * top folder and its program at the root; ffmpeg's is named for a build and holds `bin/`; Inkscape's
 * AppImage is a squashfs (made by the system's mksquashfs behind a stand-in ELF runtime) with
 * AppRun at its root, two absolute symlinks the builder left, a fonts.conf of its own and a file
 * with two names.
 */
// 1 MiB of zeros, which compresses to a few hundred bytes
const zeros = '\0'.repeat(1024 * 1024);

const BLENDER_TOP = 'blender-5.2.3-linux-x64';
const BLENDER_PATH = '/blender/Blender5.2/blender-5.2.3-linux-x64.tar.xz';

const blenderArchive = (extra: Record<string, Entry> = {}): Uint8Array =>
  xzball(BLENDER_TOP, {
    blender: { mode: 0o755, text: '#!blender' },
    '5.2/scripts/startup/bl_app.py': 'py',
    'license/GPL.txt': 'gpl',
    ...extra,
  });

// Blender pinned to what `archive` is (its sha256 and length), unless `digest` says otherwise; its
// two mirrors are the two fake vendors.
const blenderOf = (archive: Uint8Array, digest = sha256Of(archive)): ToolchainDefinition =>
  createBlenderDefinition({
    mirrors: [`${vendor.origin}/blender`, `${mirror.origin}/blender`],
    releases: { '5.2.3': { sha256: digest, bytes: archive.length } },
  });

// The same definition with `change` applied to every archive its release names.
const withArchive = (
  definition: ToolchainDefinition,
  change: Partial<Archive>,
): ToolchainDefinition => ({
  ...definition,
  release: async (version, get) =>
    (await definition.release(version, get)).map((archive) => ({ ...archive, ...change })),
});

describe('a Blender .tar.xz', () => {
  // Bug caught (High): an xz archive read as gzip, its top folder kept, or its program not at the
  // root where binDirs `.` puts it on PATH; a pin that names the address that did not serve it; an
  // install left writable; or the first mirror asked when the vendor's order was the definition's.
  test('installs through the first mirror that serves it', async () => {
    vendor.routes.set(BLENDER_PATH, () => new Response(blenderArchive()));
    const installed = await createInstaller({ root }).install(blenderOf(blenderArchive()), '5.2.3');

    expect(lstatSync(join(installed.path, 'blender')).mode & 0o777).toBe(0o555);
    expect(readFileSync(join(installed.path, '5.2/scripts/startup/bl_app.py'), 'utf8')).toBe('py');
    expect(existsSync(join(installed.path, BLENDER_TOP))).toBe(false);
    expect(installed.pin.archives[0]?.url).toBe(`${vendor.origin}${BLENDER_PATH}`);
    expect(mirror.seen).toEqual([]);
    expect(stagingEntries()).toEqual([]);
  });

  // Bug caught, one per row (High): a mirror that is down, or has not the file, failing an install
  // another mirror could serve; a mirror that serves other bytes than the pin taking the install
  // (or the next mirror being asked instead of refusing, which would let a hostile first mirror
  // choose); no mirror serving it reported as anything but the vendor not answering.
  test.each<[string, boolean, boolean, ToolchainsErrorCode | null]>([
    ['the first mirror has not the file', false, true, null],
    ['the first mirror serves other bytes', true, true, 'checksumMismatch'],
    ['no mirror has the file', false, false, 'vendorFailed'],
  ])('%s', async (_name, firstServes, secondServes, code) => {
    const good = blenderArchive();
    // the same length as the pin, other bytes
    const other = Uint8Array.from(good);
    other[other.length - 1] = (other[other.length - 1] ?? 0) ^ 0xff;
    if (firstServes) vendor.routes.set(BLENDER_PATH, () => new Response(other));
    if (secondServes) mirror.routes.set(BLENDER_PATH, () => new Response(good));
    const attempt = createInstaller({ root }).install(blenderOf(good), '5.2.3');

    if (code === null) {
      expect((await attempt).pin.archives[0]?.url).toBe(`${mirror.origin}${BLENDER_PATH}`);
      expect(vendor.seen).toEqual([`GET ${BLENDER_PATH}`]);
    } else {
      const error = await refusal(attempt);
      expect(error.code).toBe(code);
      expect(existsSync(installPath(root, 'blender', '5.2.3'))).toBe(false);
      // a refused digest does not move on to the next mirror
      if (code === 'checksumMismatch') expect(mirror.seen).toEqual([]);
    }
    expect(stagingEntries()).toEqual([]);
  });

  // Bug caught, one per row (High): an xz stream that is damaged, cut off, or not xz at all
  // installing whatever tar made of what reached it (a short tar can end cleanly), or leaving xz
  // running; a bomb or a stalled unpack that only the gzip path stops; and the rule tar.gz archives
  // are held to (a hard link) not applying because the bytes came through xz.
  test.each<[string, () => Uint8Array, UnpackLimits | null, string]>([
    ['a stream cut off', () => blenderArchive().subarray(0, 120), null, 'was refused by xz'],
    [
      'bytes that are not xz',
      () => tarball(BLENDER_TOP, { blender: 'x' }),
      null,
      'was refused by xz',
    ],
    [
      'a bomb',
      () => blenderArchive({ 'lib/zeros': zeros }),
      { ...UNPACK_LIMITS, floorBytes: 0 },
      'bytes, 10 times its download; tar was stopped',
    ],
    [
      'a hard link',
      () => blenderArchive({ 'lib/twin': { hardLink: 'blender' } }),
      null,
      'lib/twin is a hard link (one file with 2 names)',
    ],
  ])('%s refuses and leaves nothing', async (_name, archiveOf, unpackLimits, says) => {
    const archive = archiveOf();
    vendor.routes.set(BLENDER_PATH, () => new Response(archive));
    const error = await refusal(
      createInstaller({ root, ...(unpackLimits === null ? {} : { unpackLimits }) }).install(
        blenderOf(archive),
        '5.2.3',
      ),
    );

    expect(error.code).toBe('archiveRefused');
    expect(error.message).toContain(says);
    expect(existsSync(installPath(root, 'blender', '5.2.3'))).toBe(false);
    expect(stagingEntries()).toEqual([]);
  });

  test('a tar that never finishes is killed at the unpack time limit, xz with it', async () => {
    const archive = blenderArchive();
    vendor.routes.set(BLENDER_PATH, () => new Response(archive));
    await withStalledTool('tar', null, async () => {
      const error = await refusal(
        createInstaller({ root, unpackLimits: STALL_LIMITS }).install(blenderOf(archive), '5.2.3'),
      );

      expect(error.code).toBe('archiveRefused');
      expect(error.message).toContain('took longer than 0.2 s to unpack; tar was stopped');
      expect(existsSync(installPath(root, 'blender', '5.2.3'))).toBe(false);
      expect(stagingEntries()).toEqual([]);
    });
  });
});

// ffmpeg: a release read from a GitHub-shaped listing, one archive named for its build.
const FFMPEG_HOUR = '2026-11-09-12-42';
const FFMPEG_FILE = 'ffmpeg-n9.0.2-48-gd4070a14ce-linux64-lgpl-9.0.tar.xz';
const FFMPEG_RELEASE = '/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-2026-11-09-12-42';

const ffmpegOf = (): ToolchainDefinition =>
  createFfmpegDefinition({ api: vendor.origin, site: vendor.origin, assets: mirror.origin });

describe('an ffmpeg release', () => {
  const build = (): Uint8Array =>
    xzball(FFMPEG_FILE.replace('.tar.xz', ''), {
      'bin/ffmpeg': { mode: 0o755, text: '#!ffmpeg' },
      'bin/ffprobe': { mode: 0o755, text: '#!ffprobe' },
      'bin/ffplay': { mode: 0o755, text: '#!ffplay' },
      'LICENSE.txt': 'lgpl',
    });

  // The release as GitHub lists it: every decoy of the real build's name BEFORE it, in the order a
  // careless `find` would take the first of. `lgpl: false` lists the GPL builds only; `sums: false`
  // leaves the real build's line out of checksums.sha256.
  const serve = (
    archive: Uint8Array,
    { lgpl = true, sums = true }: { lgpl?: boolean; sums?: boolean } = {},
  ): void => {
    const asset = (name: string, size = 1): object => ({ name, size });
    vendor.routes.set(
      `/repos/FFmpeg-Builds/FFmpeg-Builds/releases/tags/autobuild-${FFMPEG_HOUR}`,
      () =>
        Response.json({
          tag_name: `autobuild-${FFMPEG_HOUR}`,
          assets: [
            asset('checksums.sha256'),
            asset('ffmpeg-n9.0.2-48-gd4070a14ce-linux64-gpl-9.0.tar.xz'),
            asset('ffmpeg-n9.0.2-48-gd4070a14ce-linux64-gpl-shared-9.0.tar.xz'),
            asset('ffmpeg-n9.0.2-48-gd4070a14ce-linux64-lgpl-shared-9.0.tar.xz'),
            asset('ffmpeg-n9.0.2-48-gd4070a14ce-linuxarm64-lgpl-9.0.tar.xz'),
            asset('ffmpeg-N-128718-gb2b543c079-linux64-lgpl.tar.xz'),
            asset('ffmpeg-n8.1.3-34-ga35157abb9-linux64-lgpl-8.1.tar.xz'),
            ...(lgpl ? [asset(FFMPEG_FILE, archive.length)] : []),
          ],
        }),
    );
    vendor.routes.set(
      `${FFMPEG_RELEASE}/checksums.sha256`,
      () =>
        new Response(
          [
            `${'1'.repeat(64)}  ffmpeg-n8.1.3-34-ga35157abb9-linux64-lgpl-8.1.tar.xz`,
            `${'3'.repeat(64)}  ffmpeg-n9.0.2-48-gd4070a14ce-linux64-gpl-9.0.tar.xz`,
            ...(sums ? [`${sha256Of(archive)}  ${FFMPEG_FILE}`] : []),
            `${'2'.repeat(64)}  ffmpeg-n9.0.2-48-gd4070a14ce-linuxarm64-lgpl-9.0.tar.xz`,
          ].join('\n'),
        ),
    );
    vendor.routes.set(`${FFMPEG_RELEASE}/${FFMPEG_FILE}`, redirectTo(`${mirror.origin}/asset`));
    mirror.routes.set('/asset', () => new Response(archive));
  };

  // Bug caught (High): the wrong build of a release taken (another series, the GPL or shared
  // build, the arm64 sums line, the master build with no ffmpeg number; each listed before the real
  // one), so a sandbox gets a
  // different ffmpeg than the version says or an install that cannot be verified; ffplay left in
  // (143 MB of every install); or a pin that does not record the digest of the file it installed.
  test('installs the LGPL build of the series asked for, checked against its own sums line', async () => {
    const archive = build();
    serve(archive);
    const installed = await createInstaller({ root }).install(ffmpegOf(), `9.0.2+${FFMPEG_HOUR}`);

    expect(existsSync(join(installed.path, 'bin/ffmpeg'))).toBe(true);
    expect(existsSync(join(installed.path, 'bin/ffprobe'))).toBe(true);
    expect(existsSync(join(installed.path, 'bin/ffplay'))).toBe(false);
    expect(installed.pin.archives[0]).toMatchObject({
      url: `${vendor.origin}${FFMPEG_RELEASE}/${FFMPEG_FILE}`,
      digest: sha256Of(archive),
    });
    expect(stagingEntries()).toEqual([]);
  });

  // Bug caught, one per row (High, the licence): a release that lists only the GPL build of the
  // version asked for (the first asset a loose match would take) installed as the LGPL build, so
  // the hub ships GPL code it told the owner was LGPL; or the real build's sums line missing and the
  // install going ahead on another file's line, or unverified.
  test.each<[string, { lgpl?: boolean; sums?: boolean }, ToolchainsErrorCode, string]>([
    ['a release with only the GPL build', { lgpl: false }, 'versionNotFound', 'has no LGPL'],
    [
      'a build with no line in checksums.sha256',
      { sums: false },
      'unverifiable',
      'publishes no sha256',
    ],
  ])('%s refuses before downloading anything', async (_name, listing, code, says) => {
    serve(build(), listing);
    const error = await refusal(
      createInstaller({ root }).install(ffmpegOf(), `9.0.2+${FFMPEG_HOUR}`),
    );

    expect(error.code).toBe(code);
    expect(error.message).toContain(says);
    expect(vendor.hits(`${FFMPEG_RELEASE}/${FFMPEG_FILE}`)).toBe(0);
    expect(
      vendor.hits(`${FFMPEG_RELEASE}/ffmpeg-n9.0.2-48-gd4070a14ce-linux64-gpl-9.0.tar.xz`),
    ).toBe(0);
    expect(existsSync(installPath(root, 'ffmpeg', `9.0.2+${FFMPEG_HOUR}`))).toBe(false);
    expect(stagingEntries()).toEqual([]);
  });

  // Bug caught (High): a version the release has no build of (another series, a release GitHub
  // pruned) installed as a neighbouring one, or failing as a download error instead of not found.
  test('a version the release has no build of is not found', async () => {
    serve(build());
    const error = await refusal(
      createInstaller({ root }).install(ffmpegOf(), `9.1.0+${FFMPEG_HOUR}`),
    );

    expect(error.code).toBe('versionNotFound');
    expect(vendor.hits(`${FFMPEG_RELEASE}/${FFMPEG_FILE}`)).toBe(0);
    expect(stagingEntries()).toEqual([]);
  });
});

// Inkscape: an AppImage and its alias, with the builder's absolute links and fonts.conf dropped.
const INKSCAPE_PATH = '/gallery/item/7/Inkscape-9.9.9.AppImage';

const inkscapeFiles: Record<string, Entry> = {
  AppRun: { mode: 0o755, text: '#!/bin/sh\n' },
  'usr/bin/inkscape': { mode: 0o755, text: '#!inkscape' },
  'etc/fonts/fonts.conf': "<!-- the builder's -->",
  'lib64/ld-linux-x86-64.so.2': { link: '/lib/x86_64-linux-gnu/ld-2.31.so' },
  'usr/lib/python3.8/sitecustomize.py': { link: '/etc/python3.8/sitecustomize.py' },
  'usr/lib/python3.9/distutils/a.py': 'py',
  'usr/lib/python3.9/distutils/b.py': { hardLink: 'usr/lib/python3.9/distutils/a.py' },
};

// Inkscape pinned to what `image` is; fonts are left to Playwright's row.
const inkscapeOf = (image: Uint8Array): ToolchainDefinition => {
  vendor.routes.set(INKSCAPE_PATH, redirectTo(`${mirror.origin}/dl/Inkscape-9.9.9.AppImage`));
  mirror.routes.set('/dl/Inkscape-9.9.9.AppImage', () => new Response(image));
  return createInkscapeDefinition({
    hosts: {
      site: vendor.origin,
      media: mirror.origin,
      github: vendor.origin,
      files: mirror.origin,
      assets: mirror.origin,
    },
    releases: {
      '9.9.9': {
        path: INKSCAPE_PATH,
        mediaPath: '/dl/Inkscape-9.9.9.AppImage',
        sha256: sha256Of(image),
        bytes: image.length,
      },
    },
    fonts: [],
  });
};

describe('an Inkscape AppImage', () => {
  // Bug caught (High): the squashfs not unpacked at the ELF-computed offset, or the AppImage run
  // to open it; the two absolute symlinks the builder left refusing the whole install (or being
  // kept); the 35 hard links a squashfs holds refused, or kept as copies that double the disk
  // total; the vendor's fonts.conf left in place of ours, so the fonts the install brings are never
  // read, or ours naming the fonts by a path relative to it, which the AppImage's old fontconfig
  // ignores (text drawn as nothing, exit 0; found by the end-to-end run, not by any fixture); the
  // `inkscape` alias missing, absolute (so it breaks when the install is mounted
  // elsewhere), or not resolving to AppRun.
  test("unpacks whole, keeps its hard links, drops the builder's links, and gets its alias", async () => {
    const installed = await createInstaller({ root }).install(
      inkscapeOf(appImage(inkscapeFiles)),
      '9.9.9',
    );
    const at = (path: string): string => join(installed.path, path);

    expect(lstatSync(at('AppRun')).mode & 0o777).toBe(0o555);
    expect(lstatSync(at('lib64/ld-linux-x86-64.so.2'), { throwIfNoEntry: false })).toBeUndefined();
    expect(
      lstatSync(at('usr/lib/python3.8/sitecustomize.py'), { throwIfNoEntry: false }),
    ).toBeUndefined();
    // ours, not the builder's
    expect(readFileSync(at('etc/fonts/fonts.conf'), 'utf8')).toContain(
      `<dir>${installed.path}/fonts/liberation</dir>`,
    );
    expect(readlinkSync(at('bin/inkscape'))).toBe('../AppRun');
    expect(readFileSync(at('bin/inkscape'), 'utf8')).toBe('#!/bin/sh\n');
    expect(statSync(at('usr/lib/python3.9/distutils/a.py')).nlink).toBe(2);
    expect(statSync(at('usr/lib/python3.9/distutils/a.py')).ino).toBe(
      statSync(at('usr/lib/python3.9/distutils/b.py')).ino,
    );
    expect(stagingEntries()).toEqual([]);
  });

  // Bug caught, one per row (High): a squashfs that says what no checksum catches when the vendor
  // is the one who changed it (the pin proves integrity, not authenticity), or a file the hub
  // misreads: a directory entry spelled `..` written outside the folder, an absolute symlink the
  // definition did not name for dropping, a fifo, a file that is not an AppImage, one that is not
  // type 2, a header table that ends outside the file or at no squashfs (the offset is the one
  // thing read from untrusted bytes before unsquashfs runs), a squashfs it can neither list nor
  // unpack (either exit of unsquashfs), a bomb under a small download, and an
  // unpack that stalls. Each leaves nothing at the install's path or in staging.
  const bombFiles: Record<string, Entry> = { AppRun: 'x', 'lib/zeros': zeros };
  test.each<
    [
      string,
      Record<string, Entry>,
      { fault?: AppImageFault; patch?: [string, string] },
      UnpackLimits | null,
      string,
    ]
  >([
    [
      'a directory entry spelled ..',
      { AppRun: 'x', 'd/Qq': 'pwned' },
      { patch: ['Qq', '..'] },
      null,
      'invalid characters in name',
    ],
    [
      'an absolute symlink the definition does not drop',
      { AppRun: 'x', 'lib/abs': { link: '/etc/passwd' } },
      {},
      null,
      'lib/abs is a symlink that leads outside',
    ],
    ['a fifo', { AppRun: 'x', 'lib/pipe': 'fifo' }, {}, null, 'lib/pipe is a fifo'],
    [
      'a file that is not an AppImage',
      { AppRun: 'x' },
      { fault: 'not-elf' },
      null,
      'no ELF header',
    ],
    [
      'an AppImage of type 1',
      { AppRun: 'x' },
      { fault: 'not-type-2' },
      null,
      'not a type-2 AppImage',
    ],
    [
      'a header table that ends outside the file',
      { AppRun: 'x' },
      { fault: 'offset-past-end' },
      null,
      'ends outside the file',
    ],
    [
      'a header table that ends where no squashfs is',
      { AppRun: 'x' },
      { fault: 'offset-elsewhere' },
      null,
      'no squashfs follows its ELF runtime',
    ],
    [
      'a squashfs that unsquashfs cannot list',
      { AppRun: 'x' },
      { fault: 'garbage' },
      null,
      'unsquashfs could not read it',
    ],
    [
      'a squashfs that lists and cannot be unpacked',
      { AppRun: 'x', 'lib/data': 'x'.repeat(300_000) },
      { fault: 'corrupt-data' },
      null,
      'unsquashfs failed',
    ],
    ['a bomb', bombFiles, {}, { ...UNPACK_LIMITS, floorBytes: 0 }, 'unpacks to more than'],
  ])('%s refuses and leaves nothing', async (_name, entries, options, unpackLimits, says) => {
    const error = await refusal(
      createInstaller({ root, ...(unpackLimits === null ? {} : { unpackLimits }) }).install(
        inkscapeOf(appImage(entries, options)),
        '9.9.9',
      ),
    );

    expect(error.code).toBe('archiveRefused');
    expect(error.message).toContain(says);
    expect(error.message).not.toContain(root);
    expect(existsSync(installPath(root, 'inkscape', '9.9.9'))).toBe(false);
    expect(stagingEntries()).toEqual([]);
  });

  test('an unsquashfs that never finishes is killed at the unpack time limit', async () => {
    await withStalledTool('unsquashfs', '-ll', async () => {
      const error = await refusal(
        createInstaller({ root, unpackLimits: STALL_LIMITS }).install(
          inkscapeOf(appImage({ AppRun: 'x' })),
          '9.9.9',
        ),
      );

      expect(error.code).toBe('archiveRefused');
      expect(error.message).toContain('took longer than 0.2 s to unpack; unsquashfs was stopped');
      expect(existsSync(installPath(root, 'inkscape', '9.9.9'))).toBe(false);
      expect(stagingEntries()).toEqual([]);
    });
  });

  // Bug caught (High): a setuid bit in a squashfs reaching an install. unsquashfs, run as the
  // hub's user, drops the bit when it cannot chown; as root it would keep it, and the tree check
  // refuses it. Either way no setuid file is in an install.
  test('a setuid file never arrives with its bit', async () => {
    const outcome = await createInstaller({ root })
      .install(
        inkscapeOf(appImage({ AppRun: 'x', 'bin/su': { mode: 0o4755, text: 'x' } })),
        '9.9.9',
      )
      .then(
        (installed) => installed,
        (error: unknown) => error,
      );

    if (outcome instanceof ToolchainsError) {
      expect(outcome.message).toContain('bin/su has a setuid or setgid bit');
    } else {
      expect((outcome as Installed).path).toContain('inkscape');
      expect(statSync(join((outcome as Installed).path, 'bin/su')).mode & 0o6000).toBe(0);
    }
  });

  // Bug caught (High): a full volume under unsquashfs reported as a refused archive, so the owner
  // is told the vendor's file is bad and not that the cache volume is full (the tar path says the
  // latter). A full volume cannot be made here, so a stand-in `unsquashfs` first on PATH lists
  // through the real one and fails the unpack the way a full disk does.
  test('a full volume under unsquashfs is noDiskSpace, not a refused archive', async () => {
    const real = Bun.which('unsquashfs') ?? '/usr/bin/unsquashfs';
    const bin = mkdtempSync(join(root, 'stub-'));
    writeFileSync(
      join(bin, 'unsquashfs'),
      `#!/bin/sh\nif [ "$1" = "-ll" ]; then exec ${real} "$@"; fi\necho "write_file: failed to write /x, because No space left on device" >&2\nexit 1\n`,
      { mode: 0o755 },
    );
    const path = process.env['PATH'];
    process.env['PATH'] = `${bin}:${path ?? ''}`;
    try {
      const error = await refusal(
        createInstaller({ root }).install(inkscapeOf(appImage({ AppRun: 'x' })), '9.9.9'),
      );

      expect(error.code).toBe('noDiskSpace');
      expect(existsSync(installPath(root, 'inkscape', '9.9.9'))).toBe(false);
      expect(stagingEntries()).toEqual([]);
    } finally {
      process.env['PATH'] = path;
    }
  });

  // Bug caught (High): an AppImage that brings the path of the alias the hub made (`bin/inkscape`)
  // replacing it, so what `inkscape` runs is the archive's choice and not the definition's.
  test("an archive that brings the alias's path refuses", async () => {
    const error = await refusal(
      createInstaller({ root }).install(
        inkscapeOf(appImage({ AppRun: 'x', 'bin/inkscape': { mode: 0o755, text: 'planted' } })),
        '9.9.9',
      ),
    );

    expect(error.code).toBe('archiveRefused');
    expect(error.message).toContain('bin/inkscape is in more than one of them');
    expect(existsSync(installPath(root, 'inkscape', '9.9.9'))).toBe(false);
  });
});

describe('the hard link rule', () => {
  // Bug caught, one per row (High): tree.ts letting a squashfs's hard links through by dropping the
  // rule altogether, so a file with a name outside the tree (the freeze would chmod that file
  // wherever it is) passes; or still refusing the links a squashfs holds between its own files.
  test.each<[string, boolean, boolean, string | null]>([
    ['both names inside, allowed', true, true, null],
    ['both names inside, not allowed', false, true, 'a.txt is a hard link (one file with 2 names)'],
    [
      'a name outside, allowed',
      true,
      false,
      'a.txt is a hard link with a name outside the install (2 names, 1 inside)',
    ],
  ])('%s', (_name, allowed, bothInside, says) => {
    const work = mkdtempSync(join(root, 'links-'));
    const tree = join(work, 'tree');
    mkdirSync(tree);
    writeFileSync(join(tree, 'a.txt'), 'x');
    linkSync(join(tree, 'a.txt'), bothInside ? join(tree, 'b.txt') : join(work, 'outside.txt'));
    const check = (): void => {
      checkTree(tree, 'X', { ...STRICT_TREE, hardLinks: allowed });
    };

    if (says === null) expect(check).not.toThrow();
    else expect(check).toThrow(says);
  });
});

describe('a definition that names a path outside its install', () => {
  // Bug caught, one per row (Low: a mistake in this repository's own definition, which the brief
  // that asked for the check names, and which fails the first install loudly): an archive unpacked into a folder outside the install, a drop
  // that deletes outside it, or an AppImage told to strip or select inside a squashfs it unpacks
  // whole, found at the first install instead of silently honoured.
  test.each<[string, () => ToolchainDefinition, Partial<Archive>, string]>([
    [
      'an unpack folder outside',
      () => blenderOf(blenderArchive()),
      { into: '../escape' },
      'unpacks into ../escape, which is not inside the install',
    ],
    [
      'a drop outside',
      () => blenderOf(blenderArchive()),
      { drop: ['../../x'] },
      'drops ../../x, which is not inside the install',
    ],
    [
      'an AppImage that strips',
      () => inkscapeOf(appImage(inkscapeFiles)),
      { strip: 1 },
      'strips or selects inside an AppImage',
    ],
  ])('%s fails before anything is downloaded', async (_name, definitionOf, change, says) => {
    const definition = withArchive(definitionOf(), change);
    const error = await createInstaller({ root })
      .install(definition, definition.name === 'blender' ? '5.2.3' : '9.9.9')
      .then(
        () => null,
        (thrown: unknown) => thrown,
      );

    expect(String((error as Error | null)?.message)).toContain(says);
    expect(vendor.seen).toEqual([]);
    expect(stagingEntries()).toEqual([]);
  });
});
