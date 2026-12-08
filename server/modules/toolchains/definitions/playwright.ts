import { join } from 'node:path';
import { fieldsOf, sha256 } from '../definition';
import type { Archive, InstallFile, ToolchainDefinition } from '../definition';
import { ToolchainsError } from '../errors';
import { fontArchives, FONTS, fontsConf } from './fonts';
import type { Font } from './fonts';

// cspell:words chromium fontconfig liberationfonts dejavu googleapis githubusercontent alikes

/*
 * Playwright, the project's browser automation (docs/toolchains.md, "Playwright"): one install is
 * the whole kit, never a part of it, so a project that picks it has all of
 *  - playwright-core, from the npm registry (its CLI and its library), in `core/`;
 *  - chromium-headless-shell, the headless Chromium Playwright drives, from Chrome for Testing
 *    through Playwright's own download address, in
 *    `browsers/chromium_headless_shell-<revision>/chrome-headless-shell-linux64/`, which is the
 *    layout Playwright looks for under PLAYWRIGHT_BROWSERS_PATH;
 *  - Playwright's own ffmpeg build (a static ffmpeg of 2.2 MiB, LGPL), from the same address, in
 *    `browsers/ffmpeg-<revision>/ffmpeg-linux`, which is where Playwright looks for the encoder
 *    that records a page's video (it never reads ffmpeg from PATH), so the hub's browser driver
 *    (browserDriver/) records with no other toolchain attached;
 *  - Liberation and DejaVu Sans fonts, in `fonts/`, with the `fonts.conf` that points Chromium at
 *    them (FONTCONFIG_FILE). The image has no fonts at all, and with none Chromium draws generic
 *    families as blanks;
 *  - `bin/playwright`, a launcher that runs the CLI under Bun with those two variables set from its
 *    own place, so `playwright-<version>` runs its own version's browser.
 * `@playwright/test`, the test runner, is not in it: the agent installs it into its project (the
 * prompt says how).
 *
 * A version is a playwright-core version, 1.65.0. It is installable when RELEASES has a row for it:
 * the Chromium build that core pins (its browsers.json: `chromium-headless-shell`'s
 * `browserVersion` and `revision`) and the sha256 and length of that build's zip. Google publishes
 * no sha256 for it (Chrome for Testing lists an md5 and a CRC-32 only), so the hub pins one it
 * computed itself, per version, here: integrity on the first download, as the Dockerfile's
 * OpenVSCode server is. A version is added by a row (docs/toolchains.md says how); the catalog
 * offers only versions with one, so a version the registry has and no row names reads as not found.
 *
 * playwright-core is checked against the sha512 `dist.integrity` the npm registry lists for the
 * version (the vendor's own digest, read at install time, as Node's SHASUMS256.txt is). The fonts
 * (fonts.ts, shared with Inkscape) come from their projects' GitHub releases, with a sha256 and
 * length pinned there, so the kit's folder is self-contained.
 *
 * The browser needs shared libraries the image has to carry (the Dockerfile's second apt layer).
 * In a launch the kit's CLI runs under the image's Bun, so no Node is needed.
 */

export interface Release {
  // chromium-headless-shell's browserVersion and revision in this core's browsers.json
  chromium: string;
  revision: string;
  // the zip's sha256 and length, as computed from the download
  shellSha256: string;
  shellBytes: number;
  // the ffmpeg build this core pins (its browsers.json: `ffmpeg`'s `revision`), and its zip's
  // sha256 and length, as computed from the download
  ffmpegRevision: string;
  ffmpegSha256: string;
  ffmpegBytes: number;
}

export const RELEASES: Readonly<Record<string, Release>> = {
  '1.65.0': {
    chromium: '158.0.8127.18',
    revision: '1254',
    shellSha256: '18352d22cb0cdf520cbff2ad8c41391f0e02a72886cb53b0fde4bdfc4bd075d6',
    shellBytes: 131_998_580,
    ffmpegRevision: '1013',
    ffmpegSha256: 'ee986434d158f74fb5d9c5ff1092026ceedb63f324fe90b5be89460926b7b679',
    ffmpegBytes: 2_302_701,
  },
};

export interface Hosts {
  // https://registry.npmjs.org
  npm: string;
  // https://cdn.playwright.dev, which redirects to Chrome for Testing's bucket
  cdn: string;
  // https://storage.googleapis.com
  storage: string;
  // https://github.com, which redirects a font download to the next two
  github: string;
  // https://objects.githubusercontent.com
  files: string;
  // https://release-assets.githubusercontent.com
  assets: string;
}

const LAUNCHER = `#!/bin/sh
# Playwright's CLI under Bun, with its browser and fonts from the folder this file is in.
here="$(dirname "$(readlink -f "$0")")/.."
export PLAYWRIGHT_BROWSERS_PATH="$here/browsers" FONTCONFIG_FILE="$here/fonts/fonts.conf"
exec bun "$here/core/cli.js" "$@"
`;

// npm's dist.integrity, "sha512-<base64>", as hex; null for anything else.
const sha512Of = (integrity: unknown): string | null => {
  const match =
    typeof integrity === 'string' ? /^sha512-([A-Za-z0-9+/]{86}==)$/.exec(integrity) : null;
  return match?.[1] === undefined ? null : Buffer.from(match[1], 'base64').toString('hex');
};

const releaseOf = (releases: Readonly<Record<string, Release>>, version: string): Release => {
  const row = releases[version];
  if (row === undefined) {
    throw new ToolchainsError(
      `The hub carries no Playwright ${version}: it installs only versions whose browser it has a checksum for (${Object.keys(releases).join(', ')})`,
      'notFound',
      'versionNotFound',
    );
  }
  return row;
};

const ffmpegFileOf = (revision: string): string => `browsers/ffmpeg-${revision}/ffmpeg-linux`;

// An install made before the kit carried ffmpeg is completed at its next install request. The
// definition's `requires` is one list for every version, so it names the file only while every row
// pins the same revision; with two, a version would lack the other's file and be "completed" with
// nothing to add at every launch.
const ffmpegFilesRequired = (releases: Readonly<Record<string, Release>>): Array<string> => {
  const revisions = new Set(Object.values(releases).map(({ ffmpegRevision }) => ffmpegRevision));
  return revisions.size === 1 ? [...revisions].map(ffmpegFileOf) : [];
};

export const createPlaywrightDefinition = ({
  hosts,
  releases = RELEASES,
  fonts = FONTS,
}: {
  hosts: Hosts;
  // a test's own rows and fonts, with the checksums of what its fake vendors serve
  releases?: Readonly<Record<string, Release>>;
  fonts?: ReadonlyArray<Font>;
}): ToolchainDefinition => ({
  name: 'playwright',
  label: 'Playwright',
  vendor: 'Playwright, from npm and Chrome for Testing',
  origins: [...new Set(Object.values(hosts).map((host) => new URL(host).origin))],
  versionPattern: /^[0-9]+\.[0-9]+\.[0-9]+$/,
  versionSource: {
    url: (version) => `${hosts.npm}/playwright-core/${version}`,
    method: 'GET',
    listed: (body) => {
      const version = fieldsOf(body)?.['version'];
      return typeof version === 'string' && Object.hasOwn(releases, version) ? [version] : [];
    },
  },
  release: async (version, get): Promise<Array<Archive>> => {
    const row = releaseOf(releases, version);
    const manifest = fieldsOf(await get.json(`${hosts.npm}/playwright-core/${version}`));
    const integrity = fieldsOf(manifest?.['dist'])?.['integrity'];
    const hex = sha512Of(integrity);
    if (manifest?.['version'] !== version || hex === null) {
      throw new ToolchainsError(
        `npm publishes no sha512 for playwright-core ${version}, so it cannot be verified`,
        'conflict',
        'unverifiable',
      );
    }
    return [
      {
        url: `${hosts.npm}/playwright-core/-/playwright-core-${version}.tgz`,
        checksum: { algorithm: 'sha512', hex },
        bytes: null,
        kind: 'tar.gz',
        strip: 1,
        member: null,
        into: 'core',
        drop: [],
      },
      {
        url: `${hosts.cdn}/builds/cft/${row.chromium}/linux64/chrome-headless-shell-linux64.zip`,
        checksum: sha256(row.shellSha256),
        bytes: row.shellBytes,
        kind: 'zip',
        strip: 0,
        member: null,
        into: `browsers/chromium_headless_shell-${row.revision}`,
        drop: [],
      },
      {
        url: `${hosts.cdn}/builds/ffmpeg/${row.ffmpegRevision}/ffmpeg-linux.zip`,
        checksum: sha256(row.ffmpegSha256),
        bytes: row.ffmpegBytes,
        kind: 'zip',
        strip: 0,
        member: null,
        into: `browsers/ffmpeg-${row.ffmpegRevision}`,
        drop: [],
      },
      ...fontArchives(hosts, fonts),
    ];
  },
  requires: ffmpegFilesRequired(releases),
  files: (): ReadonlyArray<InstallFile> => [
    { path: 'bin/playwright', content: LAUNCHER, executable: true },
    { path: 'fonts/fonts.conf', content: fontsConf(''), executable: false },
  ],
  binDirs: ['bin'],
  versionedPrograms: [{ name: 'playwright', path: 'bin/playwright' }],
  environment: ({ install }) => ({
    env: {
      PLAYWRIGHT_BROWSERS_PATH: join(install, 'browsers'),
      FONTCONFIG_FILE: join(install, 'fonts', 'fonts.conf'),
      // the browsers are in the install, which is read-only; `playwright install` must not try
      PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1',
    },
    path: [],
  }),
  cacheHolds: null,
  launchNote: [
    'It is a whole browser kit: the Playwright CLI (playwright-core), a headless Chromium, and Liberation and DejaVu fonts, so generic font families draw (Arial, Times and Courier look-alikes; no emoji, no CJK). PLAYWRIGHT_BROWSERS_PATH and FONTCONFIG_FILE are already set. Every call starts a browser, 1 to 2 seconds. The page is a file path or a URL: a dev server you start yourself on 127.0.0.1 inside your sandbox works, and so does any file in your project; a page that loads anything from the internet shows it missing, since the browser has no route out.',
    '  - Screenshot, the whole page, desktop width: `playwright screenshot --browser chromium --viewport-size=1440,900 --full-page mockup/index.html desktop.png`',
    '  - The same at phone width: `playwright screenshot --browser chromium --viewport-size=400,800 --full-page mockup/index.html phone.png`',
    '  - To show the owner a screenshot, save it in your working directory (or /tmp) and call the share_image tool with its path.',
    "  - End-to-end tests: `playwright` is playwright-core's CLI and has no `test` command, and the `@playwright/test` runner is not in the kit. Install it in your project at the version named above, `bun add -d @playwright/test@<version>`, and run it with `bun node_modules/@playwright/test/cli.js test`: it runs under Bun and finds the kit's browser by itself. `bun test` with no path also runs `*.spec.ts` files, which belong to the Playwright runner: give `bun test` the folder of your unit tests, and set `testDir` in playwright.config.ts to the folder of the end-to-end ones.",
    "  - A script can drive the browser with no install: `import { chromium } from '/toolchains/playwright/<version>/core/index.mjs'`, then `chromium.launch()` (it finds the kit's browser).",
  ].join('\n'),
});

export const playwright = createPlaywrightDefinition({
  hosts: {
    npm: 'https://registry.npmjs.org',
    cdn: 'https://cdn.playwright.dev',
    storage: 'https://storage.googleapis.com',
    github: 'https://github.com',
    files: 'https://objects.githubusercontent.com',
    assets: 'https://release-assets.githubusercontent.com',
  },
});
