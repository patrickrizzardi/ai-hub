import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { startFakeVendor } from '../../test/fakeVendor';
import type { FakeVendor, Route } from '../../test/fakeVendor';
import type { ToolchainDefinition } from './definition';
import { createBlenderDefinition } from './definitions/blender';
import { createFfmpegDefinition } from './definitions/ffmpeg';
import { createGoDefinition } from './definitions/go';
import { createNodeDefinition } from './definitions/node';
import { createPythonDefinition } from './definitions/python';
import { createRustDefinition } from './definitions/rust';
import { createVersionChecker } from './versions';
import type { VersionState } from './versions';

/*
 * Looking a version up at its vendor (versions.ts), against fake vendors at the network boundary
 * answering in each vendor's real list format. Medium tier: a wrong answer either refuses a good
 * version the owner adds or lets one through that fails at its first install.
 *
 * Three tests, by the brief that asked for each: one realistic list per definition (six formats,
 * each answering found and not found; Blender's is a pinned row, answered without asking), the answers that must be unverified (GitHub's rate limit
 * among them) and never kept, and how long answers are kept, since one GitHub call an hour too many
 * locks the Python lookup out.
 */

let vendor: FakeVendor;
let stranger: FakeVendor;

beforeAll(() => {
  vendor = startFakeVendor();
  stranger = startFakeVendor();
});

beforeEach(() => {
  for (const fake of [vendor, stranger]) {
    fake.routes.clear();
    fake.seen.length = 0;
  }
});

afterAll(async () => {
  await Promise.all([vendor.stop(), stranger.stop()]);
});

const pythonOf = (): ToolchainDefinition =>
  createPythonDefinition({ api: vendor.origin, site: vendor.origin, assets: vendor.origin });
const nodeOf = (): ToolchainDefinition => createNodeDefinition({ dist: `${vendor.origin}/dist` });

const RELEASE = '/repos/astral-sh/python-build-standalone/releases/tags/20260101';

const FFMPEG_RELEASE =
  '/repos/FFmpeg-Builds/FFmpeg-Builds/releases/tags/autobuild-2026-11-09-12-42';

const asset = (python: string, platform: string): object => ({
  name: `cpython-${python}+20260101-${platform}-install_only.tar.gz`,
  digest: `sha256:${'0'.repeat(64)}`,
});

describe("each vendor's list", () => {
  /*
   * Bug caught, one per row (Medium): a vendor's list misread, so a version it has is refused or
   * one it lacks for linux x86_64 is let through (Go's entries for other platforms, Node's `files`,
   * Rust's per-version manifest, a Python release's assets for other platforms or versions); a
   * missing Python release tag answered as anything but not found; one GitHub call per Python
   * version instead of one per release tag; an ffmpeg release's GPL, shared, arm64 or master
   * builds offered as versions (each listed before the real build), a GPL-only series offered as
   * installable, or a two-part tag (n10.0) or a tag's own build (n11.0) not offered; or a version Blender's pinned rows do not carry answered `found`
   * because a mirror has the file (the install would then refuse a version the owner was told
   * exists), or asked about at all.
   */
  test.each<
    [
      string,
      () => ToolchainDefinition,
      Record<string, Route>,
      Array<string>,
      Array<string>,
      Record<string, number>,
    ]
  >([
    [
      "Go's every-release JSON",
      () => createGoDefinition({ site: vendor.origin, downloads: vendor.origin }),
      {
        '/dl/?mode=json&include=all': () =>
          Response.json([
            {
              version: 'go1.27.3',
              stable: true,
              files: [
                {
                  filename: 'go1.27.3.src.tar.gz',
                  os: '',
                  arch: '',
                  sha256: 'a',
                  size: 1,
                  kind: 'source',
                },
                {
                  filename: 'go1.27.3.linux-amd64.tar.gz',
                  os: 'linux',
                  arch: 'amd64',
                  sha256: 'b',
                  size: 2,
                  kind: 'archive',
                },
              ],
            },
            {
              version: 'go1.26.0',
              stable: true,
              files: [
                {
                  filename: 'go1.26.0.darwin-arm64.tar.gz',
                  os: 'darwin',
                  arch: 'arm64',
                  sha256: 'c',
                  size: 3,
                  kind: 'archive',
                },
              ],
            },
          ]),
      },
      ['1.27.3'],
      ['1.26.0', '1.99.0'],
      { '/dl/?mode=json&include=all': 1 },
    ],
    [
      "Node's index.json",
      nodeOf,
      {
        '/dist/index.json': () =>
          Response.json([
            { version: 'v26.13.0', lts: 'Iron', files: ['linux-x64', 'osx-arm64-tar'] },
            { version: 'v25.0.0', lts: false, files: ['win-x64-zip'] },
          ]),
      },
      ['26.13.0'],
      ['25.0.0', '99.0.0'],
      { '/dist/index.json': 1 },
    ],
    [
      "Rust's channel manifest per version",
      () =>
        createRustDefinition({
          dist: `${vendor.origin}/dist`,
          site: vendor.origin,
          assets: vendor.origin,
        }),
      { '/dist/channel-rust-1.99.1.toml': () => new Response('[pkg.rust]') },
      ['1.99.1'],
      ['1.999.0'],
      { '/dist/channel-rust-1.99.1.toml': 1, '/dist/channel-rust-1.999.0.toml': 1 },
    ],
    [
      "a python-build-standalone release's assets, from GitHub's API",
      pythonOf,
      {
        [RELEASE]: () =>
          Response.json({
            tag_name: '20260101',
            assets: [
              asset('3.13.9', 'x86_64-unknown-linux-gnu'),
              asset('3.12.12', 'x86_64-unknown-linux-gnu'),
              asset('3.11.1', 'aarch64-apple-darwin'),
              { name: 'SHA256SUMS' },
            ],
          }),
      },
      ['3.13.9+20260101', '3.12.12+20260101'],
      ['3.11.1+20260101', '3.10.0+20260101', '3.13.9+20250101'],
      { [RELEASE]: 1, '/repos/astral-sh/python-build-standalone/releases/tags/20250101': 1 },
    ],
    [
      "an ffmpeg release's LGPL static builds (and no GPL one), from GitHub's API",
      () =>
        createFfmpegDefinition({ api: vendor.origin, site: vendor.origin, assets: vendor.origin }),
      {
        [FFMPEG_RELEASE]: () =>
          Response.json({
            tag_name: 'autobuild-2026-11-09-12-42',
            // the decoys first, then the real builds: a series' first release has two parts
            // (n10.0), and a build of a tag itself has no commit suffix (n11.0)
            assets: [
              { name: 'checksums.sha256' },
              { name: 'ffmpeg-n9.0.2-48-gd4070a14ce-linux64-gpl-9.0.tar.xz' },
              { name: 'ffmpeg-n9.0.2-48-gd4070a14ce-linux64-gpl-shared-9.0.tar.xz' },
              { name: 'ffmpeg-n9.0.2-48-gd4070a14ce-linux64-lgpl-shared-9.0.tar.xz' },
              { name: 'ffmpeg-n9.0.2-48-gd4070a14ce-linuxarm64-lgpl-9.0.tar.xz' },
              { name: 'ffmpeg-N-128718-gb2b543c079-linux64-lgpl.tar.xz' },
              { name: 'ffmpeg-n12.0-3-gabcdef0123-linux64-gpl-12.0.tar.xz' },
              { name: 'ffmpeg-n9.0.2-48-gd4070a14ce-linux64-lgpl-9.0.tar.xz' },
              { name: 'ffmpeg-n8.1.3-34-ga35157abb9-linux64-lgpl-8.1.tar.xz' },
              { name: 'ffmpeg-n10.0-12-gabcdef0123-linux64-lgpl-10.0.tar.xz' },
              { name: 'ffmpeg-n11.0-linux64-lgpl-11.0.tar.xz' },
            ],
          }),
      },
      [
        '9.0.2+2026-11-09-12-42',
        '8.1.3+2026-11-09-12-42',
        '10.0+2026-11-09-12-42',
        '11.0+2026-11-09-12-42',
      ],
      // 12.0 is listed as a GPL build only: not a version this definition installs
      ['9.1.0+2026-11-09-12-42', '12.0+2026-11-09-12-42', '9.0.2+2026-11-08-12-35'],
      { [FFMPEG_RELEASE]: 1, [`${FFMPEG_RELEASE.replace('11-09-12-42', '11-08-12-35')}`]: 1 },
    ],
    [
      "Blender's pinned rows, with a mirror that has more",
      () =>
        createBlenderDefinition({
          mirrors: [`${vendor.origin}/blender`],
          releases: { '5.2.3': { sha256: 'a'.repeat(64), bytes: 1 } },
        }),
      { '/blender/Blender5.2/blender-5.2.3-linux-x64.tar.xz': () => new Response(null) },
      ['5.2.3'],
      ['5.2.2', '4.5.1'],
      {
        '/blender/Blender5.2/blender-5.2.3-linux-x64.tar.xz': 1,
        '/blender/Blender5.2/blender-5.2.2-linux-x64.tar.xz': 0,
        '/blender/Blender4.5/blender-4.5.1-linux-x64.tar.xz': 0,
      },
    ],
  ])('%s', async (_name, definitionOf, routes, found, notFound, calls) => {
    for (const [path, route] of Object.entries(routes)) vendor.routes.set(path, route);
    const checker = createVersionChecker();
    const definition = definitionOf();
    const answers: Record<string, VersionState> = {};
    for (const version of [...found, ...notFound]) {
      answers[version] = await checker.check(definition, version);
    }

    expect(answers).toEqual(
      Object.fromEntries([
        ...found.map((version) => [version, 'found']),
        ...notFound.map((version) => [version, 'notFound']),
      ]),
    );
    for (const [path, count] of Object.entries(calls)) expect(vendor.hits(path)).toBe(count);
  });
});

describe('an answer that cannot be read', () => {
  /*
   * Bug caught, one per row (Medium): GitHub's rate limit (403 with no calls left), a 429 or a 5xx
   * answered as not found, so a good version is refused while the vendor is busy; a vendor that
   * never answers hanging the settings update; a redirect to a host the definition does not list
   * followed; a body that is not JSON taken as an empty list; or any of these kept, so the next
   * check does not ask again.
   */
  test.each<[string, Route]>([
    [
      "GitHub's rate limit",
      () =>
        Response.json(
          { message: 'API rate limit exceeded' },
          { status: 403, headers: { 'x-ratelimit-remaining': '0' } },
        ),
    ],
    ['a 429', () => new Response('slow down', { status: 429 })],
    ['a 503', () => new Response('down', { status: 503 })],
    ['no answer within the deadline', async () => new Promise<Response>(() => undefined)],
    [
      'a redirect to a host it does not list',
      () =>
        new Response(null, { status: 302, headers: { location: `${stranger.origin}${RELEASE}` } }),
    ],
    ['a body that is not JSON', () => new Response('<html>')],
  ])('%s is unverified and not kept', async (_name, route) => {
    vendor.routes.set(RELEASE, route);
    stranger.routes.set(RELEASE, () =>
      Response.json({ assets: [asset('3.13.9', 'x86_64-unknown-linux-gnu')] }),
    );
    const checker = createVersionChecker({ timeoutMs: 50 });

    expect(await checker.check(pythonOf(), '3.13.9+20260101')).toBe('unverified');
    expect(await checker.check(pythonOf(), '3.13.9+20260101')).toBe('unverified');
    expect(vendor.hits(RELEASE)).toBe(2);
    expect(stranger.seen).toEqual([]);
  });
});

// Bug caught (Medium): a not-found answer kept past a minute, so a version released just now is
// refused for ten; or found answers and lists not kept at all, so every keystroke in the dialog is
// a call to the vendor.
test('a found version is kept 10 minutes, and an answer that lacks one 1 minute', async () => {
  let at = 0;
  let listed = ['v26.13.0'];
  vendor.routes.set('/dist/index.json', () =>
    Response.json(listed.map((version) => ({ version, files: ['linux-x64'] }))),
  );
  const checker = createVersionChecker({ now: () => at });
  const check = async (version: string): Promise<VersionState> => checker.check(nodeOf(), version);

  expect([await check('26.13.0'), await check('27.0.0')]).toEqual(['found', 'notFound']);
  at = 30_000;
  expect([await check('26.13.0'), await check('27.0.0')]).toEqual(['found', 'notFound']);
  expect(vendor.hits('/dist/index.json')).toBe(1);

  listed = ['v27.0.0'];
  at = 61_000;
  expect([await check('26.13.0'), await check('27.0.0')]).toEqual(['found', 'found']);
  expect(vendor.hits('/dist/index.json')).toBe(2);

  at = 61_000 + 10 * 60_000;
  expect(await check('26.13.0')).toBe('notFound');
  expect(vendor.hits('/dist/index.json')).toBe(3);
});
