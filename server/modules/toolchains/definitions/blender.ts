import { join } from 'node:path';
import { sha256 } from '../definition';
import type { Archive, ToolchainDefinition } from '../definition';
import { ToolchainsError } from '../errors';

// cspell:words nluug dotsrc rwth freedif halifax EEVEE EGL llvmpipe denoising noaudio numpy

/*
 * Blender, the official Linux x64 release (`blender-<version>-linux-x64.tar.xz`, one top folder,
 * 1.2 GB unpacked from 385 MB), run headless in a sandbox: `blender -b`, Cycles on the CPU, EEVEE
 * through Mesa's software OpenGL. Its main binary needs libGL, libICE, libSM, and EEVEE libEGL, from
 * the image (the Dockerfile's third apt layer); Cycles needs no GPU and no network.
 *
 * download.blender.org, Blender's own host, answers the hub's `fetch` with a Cloudflare challenge
 * (403, `cf-mitigated: challenge`) for the archive, its .sha256 and the directory listing
 * (.claude/spikes/media-tools-findings.md section 1), so the hub downloads from the mirrors
 * blender.org lists, which serve the same files at the same relative paths. A mirror is not the
 * vendor, so the archive's sha256 is pinned in RELEASES per version, never read from a mirror at
 * install time: it was compared at pin time across all four mirrors below, each serving the same
 * `blender-<version>.sha256` line and the same length, and recorded in the commit that added the row.
 * The hub tries the mirrors in order and takes the first that answers; the digest decides whether
 * what it served is Blender's.
 *
 * A version is a Blender release, 5.2.3, installable when RELEASES has a row for it (the catalog
 * offers only versions with one; docs/toolchains.md says how to add one). The lookup is a HEAD of
 * the archive on the first mirror.
 */

export interface Release {
  // the archive's sha256 and length
  sha256: string;
  bytes: number;
}

export const RELEASES: Readonly<Record<string, Release>> = {
  // 5.2.3 LTS, compared on 2026-11-09 across ftp.nluug.nl, mirrors.dotsrc.org,
  // ftp.halifax.rwth-aachen.de and mirror.freedif.org
  '5.2.3': {
    sha256: '78486c018b4443efe5e75ab54c290ed8c15abafd249b862c2c9ce2530a918eec',
    bytes: 385_331_224,
  },
};

// Blender's folder for a release: Blender5.2 for 5.2.3
const seriesOf = (version: string): string => `Blender${version.split('.').slice(0, 2).join('.')}`;

const releaseOf = (releases: Readonly<Record<string, Release>>, version: string): Release => {
  const row = releases[version];
  if (row === undefined) {
    throw new ToolchainsError(
      `The hub carries no Blender ${version}: it installs only versions whose checksum it has pinned (${Object.keys(releases).join(', ')})`,
      'notFound',
      'versionNotFound',
    );
  }
  return row;
};

export const createBlenderDefinition = ({
  mirrors,
  releases = RELEASES,
}: {
  // each mirror's address of Blender's `release` folder, in the order they are tried; the first is
  // also where a version is looked up
  mirrors: ReadonlyArray<string>;
  // a test's own rows, with the checksums of what its fake mirrors serve
  releases?: Readonly<Record<string, Release>>;
}): ToolchainDefinition => {
  const archiveAt = (mirror: string, version: string): string =>
    `${mirror}/${seriesOf(version)}/blender-${version}-linux-x64.tar.xz`;
  return {
    name: 'blender',
    label: 'Blender',
    vendor: 'blender.org, from its download mirrors',
    origins: [...new Set(mirrors.map((mirror) => new URL(mirror).origin))],
    versionPattern: /^[0-9]+\.[0-9]+\.[0-9]+$/,
    versionSource: {
      url: (version) => archiveAt(mirrors[0] ?? '', version),
      method: 'HEAD',
      listed: () => [],
      carried: (version) => Object.hasOwn(releases, version),
    },
    // nothing to read from the vendor: the row is the whole release
    // oxlint-disable-next-line typescript/promise-function-async -- a throw must become a rejection
    release: (version): Promise<Array<Archive>> =>
      new Promise((resolve) => {
        const row = releaseOf(releases, version);
        const [first = '', ...others] = mirrors.map((mirror) => archiveAt(mirror, version));
        resolve([
          {
            url: first,
            mirrors: others,
            checksum: sha256(row.sha256),
            bytes: row.bytes,
            kind: 'tar.xz',
            strip: 1,
            member: null,
            into: '',
            drop: [],
          },
        ]);
      }),
    // blender sits at the root of the install, beside its version folder
    binDirs: ['.'],
    versionedPrograms: [{ name: 'blender', path: 'blender' }],
    // EEVEE compiles its shaders on Mesa's software OpenGL at the first render and takes 36 to 39 s
    // for a small scene; with the cache kept in the project's, the next render took 7 s
    environment: ({ cache }) => ({ env: { MESA_SHADER_CACHE_DIR: join(cache, 'mesa') }, path: [] }),
    cacheHolds: "Mesa's compiled-shader cache, which EEVEE's first render of a scene fills",
    launchNote: [
      'Run it headless, always with `-b` (no window). Cycles on the CPU is the default engine to reach for; EEVEE also works, through software OpenGL, but it is slow (35 seconds or more for its first render while shaders compile, about 7 with the shader cache already in place), and prints harmless `EGL Error (0x3009)` lines. There is no GPU. Blender takes every core unless you pass `-t 4`. A scene renders at the resolution and sample count it carries, and on the CPU a large one is slow, so set `render.resolution_x`, `render.resolution_y` and the engine's samples yourself when a quick look will do (the second command below does). Nothing needs HOME to be writable, and Blender needs no network. Its Python (`bpy`, numpy) is bundled: `blender -b --python script.py`.',
      '  - Render frame 1 of a .blend to a PNG: `blender -b scene.blend -t 4 -E CYCLES -o render/frame_#### -F PNG -x 1 -f 1` (writes render/frame_0001.png)',
      '  - Render the default cube small and fast, with no .blend: `blender -b --factory-startup -noaudio -t 4 --python-expr "import bpy; s = bpy.context.scene; s.cycles.device = \'CPU\'; s.cycles.samples = 16; s.cycles.use_denoising = False; s.render.resolution_x = 640; s.render.resolution_y = 360" -E CYCLES -o render/cube_#### -F PNG -x 1 -f 1` (writes render/cube_0001.png; give the output path a folder, which Blender makes: a bare file name fails)',
      '  - To show the owner a render, call the share_image tool with the PNG path.',
    ].join('\n'),
  };
};

export const blender = createBlenderDefinition({
  mirrors: [
    'https://ftp.nluug.nl/pub/graphics/blender/release',
    'https://mirrors.dotsrc.org/blender/blender-release',
    'https://ftp.halifax.rwth-aachen.de/blender/release',
    'https://mirror.freedif.org/blender/release',
  ],
});
