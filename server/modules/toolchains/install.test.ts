import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { redirectTo, sha256Of, startFakeVendor, tarball } from '../../test/fakeVendor';
import type { Entry, FakeVendor } from '../../test/fakeVendor';
import type { ToolchainDefinition } from './definition';
import { createGoDefinition } from './definitions/go';
import { createNodeDefinition } from './definitions/node';
import { createPythonDefinition } from './definitions/python';
import { createRustDefinition } from './definitions/rust';
import { ToolchainsError } from './errors';
import type { ToolchainsErrorCode } from './errors';
import { createInstaller } from './install';
import { installPath, stagingPath } from './paths';
import { forceRemove } from './tree';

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
 * hosts, one row per thing an archive may not bring (each a separate check in tree.ts or a
 * separate tar refusal), shared downloads, the startup sweep and a removal.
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
const rustOf = (): ToolchainDefinition => createRustDefinition({ dist: `${vendor.origin}/dist` });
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

// A Rust release on the fake: three component archives laid out as static.rust-lang.org lays them.
const serveRust = (version: string): void => {
  const target = 'x86_64-unknown-linux-gnu';
  const components: Record<string, [string, Record<string, Entry>]> = {
    rustc: ['rustc', { 'bin/rustc': '#!rustc', [`lib/rustlib/${target}/bin/rust-lld`]: 'lld' }],
    cargo: ['cargo', { 'bin/cargo': '#!cargo' }],
    'rust-std': [`rust-std-${target}`, { [`lib/rustlib/${target}/lib/libstd.rlib`]: 'std' }],
  };
  for (const [name, [folder, files]] of Object.entries(components)) {
    const top = `${name}-${version}-${target}`;
    const entries: Record<string, Entry> = {
      components: folder,
      'install.sh': '#!/bin/sh\nexit 1\n',
      [`${folder}/manifest.in`]: 'file:bin/x\n',
    };
    for (const [path, entry] of Object.entries(files)) entries[`${folder}/${path}`] = entry;
    const archive = tarball(top, entries);
    vendor.routes.set(`/dist/${top}.tar.gz`, () => new Response(archive));
    vendor.routes.set(`/dist/${top}.tar.gz.sha256`, () =>
      bytesOf(`${sha256Of(archive)}  ${top}.tar.gz\n`),
    );
  }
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
      'Rust as three components, each with its .sha256',
      rustOf,
      '1.99.1',
      () => serveRust('1.99.1'),
      [
        'bin/rustc',
        'bin/cargo',
        'lib/rustlib/x86_64-unknown-linux-gnu/bin/rust-lld',
        'lib/rustlib/x86_64-unknown-linux-gnu/lib/libstd.rlib',
      ],
      ['manifest.in', 'install.sh', 'components', 'rustc', 'cargo'],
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
    expect(installed.pin.archives.length).toBe(definition.name === 'rust' ? 3 : 1);
    for (const archive of installed.pin.archives) expect(archive.sha256).toMatch(/^[0-9a-f]{64}$/);
    // at least one block per file the row lists
    expect(installed.pin.diskBytes).toBeGreaterThanOrEqual(present.length * 512);
    expect(stagingEntries()).toEqual([]);
  });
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
   * silently); and an archive's own .install.json standing in for the hub's pin.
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
  ])('%s refuses and leaves nothing', async (_name, entries, rename, says) => {
    serveNode(
      '1.2.3',
      tarball('node-v1.2.3-linux-x64', { 'bin/node': '#!node', ...entries }, rename),
    );
    const error = await refusal(createInstaller({ root }).install(nodeOf(), '1.2.3'));

    expect(error.code).toBe('archiveRefused');
    expect(error.message).toContain(says);
    expect(existsSync(installPath(root, 'node', '1.2.3'))).toBe(false);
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
