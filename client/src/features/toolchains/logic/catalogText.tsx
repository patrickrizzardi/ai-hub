import type { ReactNode } from 'react';

import type { ToolchainView } from '@shared/validation/Toolchains';

// cspell:words EEVEE ffprobe magick

/*
 * The words the Toolchains screens say about each catalog toolchain beyond what its row carries:
 * the name as the page says it, a line under its switch, where its releases are listed and a few
 * example versions. The hub's own label and vendor are written for its logs and prompts
 * ("Node.js", "static.rust-lang.org"), so a toolchain the client has no entry for reads them
 * through the generic lines until it gets its own.
 */

export interface CatalogText {
  /** The name on the card, the dialog and the project tab ("Node"). */
  readonly name: string;
  /** Under the switch while the toolchain is on. */
  readonly on: ReactNode;
  /** Under the switch while it is off. */
  readonly off: string;
  /** Where its versions are looked up, as the card's rule says it ("nodejs.org's release list"). */
  readonly lookup: string;
  /** The vendor as a refusal names it: "Node 22.99.0 isn't on nodejs.org". */
  readonly vendor: string;
  /** Example versions in the dialog's hint, newest first. */
  readonly examples: ReadonlyArray<string>;
  /** The vendor's page listing its releases; none when the client does not know it. */
  readonly releasesUrl?: string;
}

const offLine = "Off: projects can't pick it.";

const texts: Partial<Record<string, CatalogText>> = {
  node: {
    name: 'Node',
    on: (
      <>
        Node added here is the real thing, from nodejs.org, with npm. The image&rsquo;s own{' '}
        <span className="font-mono">node</span> is a stand-in that runs on Bun.
      </>
    ),
    off: offLine,
    lookup: 'nodejs.org’s release list',
    vendor: 'nodejs.org',
    examples: ['23.2.0', '22.11.0', '20.18.1'],
    releasesUrl: 'https://nodejs.org/en/about/previous-releases',
  },
  python: {
    name: 'Python',
    on: 'Python builds from python-build-standalone, a community project, not from python.org.',
    off: "Off: projects can't pick it. Builds come from python-build-standalone, a community project, not from python.org.",
    lookup: 'python-build-standalone’s release list',
    vendor: 'python-build-standalone',
    examples: ['3.13.18+20261026'],
    releasesUrl: 'https://github.com/astral-sh/python-build-standalone/releases',
  },
  go: {
    name: 'Go',
    on: 'The Go compiler and tools, from go.dev.',
    off: offLine,
    lookup: 'the Go release list',
    vendor: 'go.dev',
    examples: ['1.23.3', '1.22.9'],
    releasesUrl: 'https://go.dev/dl/',
  },
  rust: {
    name: 'Rust',
    on: 'The Rust compiler and cargo, from the official releases at rust-lang.org.',
    off: offLine,
    lookup: 'the Rust release list',
    vendor: 'rust-lang.org',
    examples: ['1.82.0', '1.81.0', '1.75.0'],
    releasesUrl: 'https://github.com/rust-lang/rust/blob/master/RELEASES.md',
  },
  playwright: {
    name: 'Playwright',
    on: 'Browser automation for end-to-end tests and screenshots: Playwright and a headless Chromium, with fonts, installed together as one.',
    off: offLine,
    lookup: 'npm, among the Playwright versions the hub has checksums for',
    vendor: 'the hub’s Playwright list',
    examples: ['1.65.0'],
    releasesUrl: 'https://github.com/microsoft/playwright/releases',
  },
  ffmpeg: {
    name: 'ffmpeg',
    on: 'ffmpeg and ffprobe for video and audio: transcoding, frame grabs and probing. A static LGPL build from BtbN, so H.264 is OpenH264 and there is no x264.',
    off: offLine,
    lookup: 'BtbN’s releases on GitHub',
    vendor: 'BtbN’s FFmpeg-Builds',
    examples: ['9.0.2+2026-11-09-12-42'],
    releasesUrl: 'https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases',
  },
  blender: {
    name: 'Blender',
    on: 'Blender, the official release, run headless for renders: Cycles on the CPU, and EEVEE in software. No GPU. About 1.2 GB on disk.',
    off: offLine,
    lookup: 'the Blender versions the hub has checksums for',
    vendor: 'the hub’s Blender list',
    examples: ['5.2.3'],
    releasesUrl: 'https://www.blender.org/download/',
  },
  inkscape: {
    name: 'Inkscape',
    on: 'Inkscape, the official AppImage unpacked without running it, for converting and editing SVG from the command line, with fonts so text draws.',
    off: offLine,
    lookup: 'the Inkscape versions the hub has checksums for',
    vendor: 'the hub’s Inkscape list',
    examples: ['1.4.4'],
    releasesUrl: 'https://inkscape.org/release/',
  },
};

export const catalogText = (toolchain: ToolchainView): CatalogText =>
  texts[toolchain.toolchain] ?? {
    name: toolchain.label,
    on: `${toolchain.label}, from ${toolchain.vendor}.`,
    off: offLine,
    lookup: `${toolchain.vendor}’s release list`,
    vendor: toolchain.vendor,
    examples: toolchain.versions.slice(0, 3).map(({ version }) => version),
  };

/**
 * What ships with the image, which is not in the catalog and cannot change: Bun, git, curl and
 * ImageMagick. The hub does not report their versions, so these are typed here: what `bun`, `git`,
 * `curl` and `magick` print in the image built from the Dockerfile (`oven/bun:1.4.4` and the
 * packages that base and the Dockerfile's apt layers bring).
 */
export const imageTools: ReadonlyArray<{
  readonly name: string;
  readonly version: string;
  readonly line: string;
  readonly extra?: string;
}> = [
  { name: 'Bun', version: '1.4.4', line: 'Ships with the image, so it’s always on' },
  {
    name: 'git',
    version: '2.47.3',
    line: 'We suggest you use our git tools rather than git in bash. They have more control for agents.',
    extra:
      'In the shell, git is read-only in practice, because the hub owns the repository. Commits, branches, pushes, pull requests and CI all go through the hub’s git tools.',
  },
  { name: 'curl', version: '8.14.1', line: 'Ships with the image, so it’s always on' },
  {
    name: 'ImageMagick',
    version: '7.1.1-43',
    line: 'Ships with the image, so it’s always on. Agents run it as magick, to resize, crop, composite and annotate pictures.',
    extra:
      'Its policy allows raster images only (PNG, JPEG, GIF, WebP, TIFF, BMP and a few more): no SVG, no scripts, no downloads, and no reading a file named inside a label. SVG goes through the Inkscape toolchain.',
  },
];
