import { join } from 'node:path';
import { fieldsOf, sha256 } from '../definition';
import type { Archive, InstallFile, ToolchainDefinition } from '../definition';
import { ToolchainsError } from '../errors';

// cspell:words chromium fontconfig liberationfonts dejavu googleapis githubusercontent alikes

/*
 * Playwright, the project's browser automation (docs/toolchains.md, "Playwright"): one install is
 * the whole kit, never a part of it, so a project that picks it has all of
 *  - playwright-core, from the npm registry (its CLI and its library), in `core/`;
 *  - chromium-headless-shell, the headless Chromium Playwright drives, from Chrome for Testing
 *    through Playwright's own download address, in
 *    `browsers/chromium_headless_shell-<revision>/chrome-headless-shell-linux64/`, which is the
 *    layout Playwright looks for under PLAYWRIGHT_BROWSERS_PATH;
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
 * come from their projects' GitHub releases, with a sha256 and length pinned here as well: the
 * Debian packages the fonts are also in are packed with xz, which the image's tar cannot read.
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
}

export const RELEASES: Readonly<Record<string, Release>> = {
  '1.65.0': {
    chromium: '158.0.8127.18',
    revision: '1254',
    shellSha256: '18352d22cb0cdf520cbff2ad8c41391f0e02a72886cb53b0fde4bdfc4bd075d6',
    shellBytes: 131_998_580,
  },
};

// The fonts every version of the kit has, each as the project publishes it.
export interface Font {
  // the address under the project's host; the archive's checksum and length
  path: (hosts: Hosts) => string;
  sha256: string;
  bytes: number;
  kind: Archive['kind'];
  strip: number;
  member: string | null;
  into: string;
}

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

const FONTS: ReadonlyArray<Font> = [
  {
    // Liberation Sans, Serif and Mono 2.1.5: metric-compatible with Arial, Times New Roman and
    // Courier New, the fonts Chrome's own package list names
    path: ({ github }) =>
      `${github}/liberationfonts/liberation-fonts/files/7261482/liberation-fonts-ttf-2.1.5.tar.gz`,
    sha256: '7191c669bf38899f73a2094ed00f7b800553364f90e2637010a69c0e268f25d0',
    bytes: 2_385_008,
    kind: 'tar.gz',
    strip: 1,
    member: null,
    into: 'fonts/liberation',
  },
  {
    // DejaVu Sans 2.37, the usual fallback for the symbols and scripts Liberation lacks (a check
    // mark, arrows, Greek and Cyrillic in bold)
    path: ({ github }) =>
      `${github}/dejavu-fonts/dejavu-fonts/releases/download/version_2_37/dejavu-sans-ttf-2.37.zip`,
    sha256: '5c6e497a2f36552cb5ffb112c413a6af39c0f3c47653662b90b4fa6499822fd7',
    bytes: 417_746,
    kind: 'zip',
    strip: 2,
    member: 'dejavu-sans-ttf-2.37/ttf',
    into: 'fonts/dejavu',
  },
];

const FONTS_CONF = `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<fontconfig>
  <!-- relative to this file, so it holds wherever the install is mounted -->
  <dir prefix="relative">liberation</dir>
  <dir prefix="relative">dejavu</dir>
  <cachedir>/tmp/fontconfig-cache</cachedir>
  <alias><family>sans-serif</family><prefer><family>Liberation Sans</family><family>DejaVu Sans</family></prefer></alias>
  <alias><family>serif</family><prefer><family>Liberation Serif</family><family>DejaVu Sans</family></prefer></alias>
  <alias><family>monospace</family><prefer><family>Liberation Mono</family><family>DejaVu Sans</family></prefer></alias>
</fontconfig>
`;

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
      ...fonts.map((font): Archive => ({
        url: font.path(hosts),
        checksum: sha256(font.sha256),
        bytes: font.bytes,
        kind: font.kind,
        strip: font.strip,
        member: font.member,
        into: font.into,
        drop: [],
      })),
    ];
  },
  files: (): ReadonlyArray<InstallFile> => [
    { path: 'bin/playwright', content: LAUNCHER, executable: true },
    { path: 'fonts/fonts.conf', content: FONTS_CONF, executable: false },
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
