import { sha256 } from '../definition';
import type { Archive, InstallFile, ToolchainDefinition } from '../definition';
import { ToolchainsError } from '../errors';
import { installPath, toolchainsRoot } from '../paths';
import { FONT_REDIRECTS, fontArchives, FONTS, fontsConf } from './fonts';
import type { Font } from './fonts';

// cspell:words appimage AppImage AppRun squashfs unsquashfs ld sitecustomize fontconfig alikes glibmm magick

/*
 * Inkscape, the official Linux AppImage: one file holding the program with its own glibc, GTK and
 * Python, which is why it needs nothing from the image but fonts. It is never run to be opened.
 * The AppImage is a squashfs behind an ELF runtime, and the hub unpacks the squashfs at the offset
 * the ELF header gives, with the image's `unsquashfs` (appimage.ts; `--appimage-extract` would
 * execute the vendor's runtime on the hub). The unpacked tree is `AppRun`, `etc/`, `lib/`, `lib64/`
 * and `usr/`, which a launch runs inside the sandbox like any other toolchain.
 *
 * One install is
 *  - the AppImage's tree, with three paths dropped: the two symlinks the builder left pointing at
 *    its own /lib and /etc (`lib64/ld-linux-x86-64.so.2` and `usr/lib/python3.8/sitecustomize.py`,
 *    both dangling on any other machine and unused: AppRun starts the bundled loader itself), and its
 *    `etc/fonts/fonts.conf`, replaced by ours;
 *  - Liberation and DejaVu Sans fonts (fonts.ts, shared with Playwright), in `fonts/`. Without fonts
 *    Inkscape draws text as nothing and exits 0, and the image has none the AppImage's own fontconfig
 *    would read. AppRun sets FONTCONFIG_FILE to `etc/fonts/fonts.conf` of its own folder before
 *    every run, so a variable cannot point at ours; the file at that path is ours instead, naming
 *    the fonts' folders by their absolute paths (the install is mounted at its own path, and the
 *    AppImage's fontconfig does not read relative ones: fonts.ts fontsConf);
 *  - `bin/inkscape`, a program alias (definition.ts ProgramAlias) to `AppRun`: AppRun runs the
 *    program named by the name it was started as, so `inkscape` on PATH runs Inkscape.
 *
 * A version is an Inkscape release, 1.4.4, installable when RELEASES has a row for it. inkscape.org
 * publishes the checksum only as free text in an HTML page ("sha256sum: ..."), which the hub does not
 * scrape, so the row pins the AppImage's sha256 and length, computed from the download and compared
 * with the page's at pin time. The row's address is the permanent gallery item
 * (`inkscape.org/gallery/item/<id>/`), which redirects to media.inkscape.org; the file there at
 * `/dl/resources/file/Inkscape-<version>.AppImage` is the mirror, since inkscape.org answers 502 for
 * minutes at a time and that name is reused for the newest release only. The lookup is a HEAD of the
 * gallery address.
 */

export interface Release {
  // the AppImage's address on inkscape.org, and on media.inkscape.org
  path: string;
  mediaPath: string;
  // its sha256 and length, as computed from the download
  sha256: string;
  bytes: number;
}

export const RELEASES: Readonly<Record<string, Release>> = {
  // 1.4.4 (2026-05-05); the sha256 is the one inkscape.org's download page prints
  '1.4.4': {
    path: '/gallery/item/59506/Inkscape-1.4.4.AppImage',
    mediaPath: '/dl/resources/file/Inkscape-1.4.4.AppImage',
    sha256: 'd217fe05c92faaed5c3af46856b6299c98933dc722819cb5bc2ca052c5522166',
    bytes: 120_236_536,
  },
};

export interface Hosts {
  // https://inkscape.org
  site: string;
  // https://media.inkscape.org
  media: string;
  // https://github.com, for the fonts
  github: string;
  // https://objects.githubusercontent.com and https://release-assets.githubusercontent.com, where a
  // font download ends
  files: string;
  assets: string;
}

// The two links the builder left to its own /lib and /etc, and the fonts.conf ours replaces.
const DROPPED = [
  'lib64/ld-linux-x86-64.so.2',
  'usr/lib/python3.8/sitecustomize.py',
  'etc/fonts/fonts.conf',
];

const releaseOf = (releases: Readonly<Record<string, Release>>, version: string): Release => {
  const row = releases[version];
  if (row === undefined) {
    throw new ToolchainsError(
      `The hub carries no Inkscape ${version}: it installs only versions whose checksum it has pinned (${Object.keys(releases).join(', ')})`,
      'notFound',
      'versionNotFound',
    );
  }
  return row;
};

export const createInkscapeDefinition = ({
  hosts,
  releases = RELEASES,
  fonts = FONTS,
}: {
  hosts: Hosts;
  // a test's own rows and fonts, with the checksums of what its fake vendors serve
  releases?: Readonly<Record<string, Release>>;
  fonts?: ReadonlyArray<Font>;
}): ToolchainDefinition => ({
  name: 'inkscape',
  label: 'Inkscape',
  vendor: 'inkscape.org',
  origins: [
    ...new Set(
      [hosts.site, hosts.media, hosts.github, hosts.files, hosts.assets].map(
        (host) => new URL(host).origin,
      ),
    ),
  ],
  versionPattern: /^[0-9]+\.[0-9]+\.[0-9]+$/,
  versionSource: {
    url: (version) => `${hosts.site}${releases[version]?.path ?? `/release/inkscape-${version}/`}`,
    method: 'HEAD',
    listed: () => [],
    carried: (version) => Object.hasOwn(releases, version),
  },
  // nothing to read from the vendor: the row is the whole release
  // oxlint-disable-next-line typescript/promise-function-async -- a throw must become a rejection
  release: (version): Promise<Array<Archive>> =>
    new Promise((resolve) => {
      const row = releaseOf(releases, version);
      resolve([
        {
          url: `${hosts.site}${row.path}`,
          mirrors: [`${hosts.media}${row.mediaPath}`],
          checksum: sha256(row.sha256),
          bytes: row.bytes,
          kind: 'appimage',
          strip: 0,
          member: null,
          into: '',
          drop: DROPPED,
        },
        ...fontArchives(hosts, fonts),
      ]);
    }),
  files: (version): ReadonlyArray<InstallFile> => [
    {
      path: 'etc/fonts/fonts.conf',
      content: fontsConf(`${installPath(toolchainsRoot(), 'inkscape', version)}/fonts/`, false),
      executable: false,
    },
  ],
  aliases: [{ path: 'bin/inkscape', target: 'AppRun' }],
  binDirs: ['bin'],
  versionedPrograms: [{ name: 'inkscape', path: 'bin/inkscape' }],
  environment: () => ({ env: {}, path: [] }),
  cacheHolds: null,
  launchNote: [
    "It is the official AppImage, unpacked, with its own Python and libraries, and Liberation and DejaVu fonts so text draws (Arial, Times and Courier look-alikes; no emoji, no CJK; another family falls back to those). Run it headless with command-line options and no display. Every call prints a few harmless lines on stderr (`Setting _INKSCAPE_GC=disable...`, `Unable to init server: Could not connect`, two glibmm warnings about PangoFT2FontMap and GtkRecentManager) and exits 0. Its settings go to `~/.config/inkscape`, which is gone when your run ends. ImageMagick's `magick` in the image refuses SVG on purpose, so convert SVG with Inkscape.",
    '  - SVG to PNG at a width (height follows): `inkscape --export-type=png --export-width=800 --export-filename=out.png input.svg`',
    '  - SVG to PDF: `inkscape --export-type=pdf --export-filename=out.pdf input.svg`',
    '  - Crop to the drawing instead of the page: add `--export-area-drawing`',
    '  - To show the owner the result, call the share_image tool with the PNG path (it takes PNG, JPEG, GIF and WebP, never SVG).',
  ].join('\n'),
});

export const inkscape = createInkscapeDefinition({
  hosts: {
    site: 'https://inkscape.org',
    media: 'https://media.inkscape.org',
    github: 'https://github.com',
    files: FONT_REDIRECTS[0],
    assets: FONT_REDIRECTS[1],
  },
});
