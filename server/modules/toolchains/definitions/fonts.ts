import { sha256 } from '../definition';
import type { Archive } from '../definition';

// cspell:words fontconfig liberationfonts dejavu cachedir

/*
 * The fonts a toolchain brings because the image has none worth the name, and with none a program
 * draws generic families as blanks: Chromium (Playwright), Inkscape, which renders text as nothing
 * with exit 0. Two pinned archives, Liberation Sans, Serif and Mono 2.1.5 and DejaVu Sans 2.37, each
 * from its project's GitHub release with a sha256 and length pinned here (the Debian packages the
 * fonts are also in are packed with xz, which the image's tar could not read before xz-utils joined
 * it, and the pins keep a toolchain's folder self-contained). Each toolchain unpacks them into
 * `fonts/liberation` and `fonts/dejavu` of its install and writes a fonts.conf (below) beside them
 * that a variable or the program itself points fontconfig at.
 *
 * GitHub redirects a font download to objects.githubusercontent.com or
 * release-assets.githubusercontent.com, so a toolchain that takes these lists those origins too.
 */

// One font archive, as its project publishes it.
export interface Font {
  // the address under the project's host; the archive's checksum and length
  path: (hosts: FontHosts) => string;
  sha256: string;
  bytes: number;
  kind: Archive['kind'];
  strip: number;
  member: string | null;
  into: string;
}

export interface FontHosts {
  // https://github.com, which redirects a font download to the two origins below
  github: string;
}

// The origins a font download passes through, on top of github.com itself.
export const FONT_REDIRECTS = [
  'https://objects.githubusercontent.com',
  'https://release-assets.githubusercontent.com',
] as const;

export const FONTS: ReadonlyArray<Font> = [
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

// The fonts as archives of a release.
export const fontArchives = (
  hosts: FontHosts,
  fonts: ReadonlyArray<Font> = FONTS,
): Array<Archive> =>
  fonts.map((font): Archive => ({
    url: font.path(hosts),
    checksum: sha256(font.sha256),
    bytes: font.bytes,
    kind: font.kind,
    strip: font.strip,
    member: font.member,
    into: font.into,
    drop: [],
  }));

/*
 * A fonts.conf for fonts unpacked as above. `toFonts` is the path to the `fonts/` folder, ending in
 * a slash: from the folder holding the fonts.conf ('' when the file sits in it) when `relative`,
 * so the install holds wherever it is mounted, else the folder's own absolute path. Relative is
 * for a fontconfig new enough to know `prefix="relative"` (Chromium's, the image's); the
 * AppImage's, Ubuntu 20.04's 2.13, ignores the attribute and reads the path from its working
 * directory, which finds nothing and draws no text, so Inkscape's names the folder outright (an
 * install is always mounted at its own path). It aliases sans-serif, serif and monospace to the
 * bundled families, and keeps fontconfig's cache in /tmp, which a sandbox has of its own.
 */
export const fontsConf = (toFonts: string, relative = true): string => {
  const prefix = relative ? ' prefix="relative"' : '';
  return `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<fontconfig>
  <dir${prefix}>${toFonts}liberation</dir>
  <dir${prefix}>${toFonts}dejavu</dir>
  <cachedir>/tmp/fontconfig-cache</cachedir>
  <alias><family>sans-serif</family><prefer><family>Liberation Sans</family><family>DejaVu Sans</family></prefer></alias>
  <alias><family>serif</family><prefer><family>Liberation Serif</family><family>DejaVu Sans</family></prefer></alias>
  <alias><family>monospace</family><prefer><family>Liberation Mono</family><family>DejaVu Sans</family></prefer></alias>
</fontconfig>
`;
};
