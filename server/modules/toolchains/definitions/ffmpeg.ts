import { checksumIn, fieldsOf, sha256 } from '../definition';
import type { Archive, ToolchainDefinition } from '../definition';
import { ToolchainsError } from '../errors';

// cspell:words BtbN autobuild lgpl libopenh libvpx libaom libopus libmp ffprobe ffplay faststart libsvtav libx Xvid

/*
 * ffmpeg, as BtbN's FFmpeg-Builds publishes it: static Linux x86_64 builds on GitHub, the build
 * ffmpeg.org's own download page points at (ffmpeg.org publishes no binaries). Each release is
 * tagged by the hour it was built, `autobuild-2026-11-09-12-42`, and holds builds of several
 * ffmpeg release series (n8.1, n9.0, master) in GPL and LGPL, static and shared. The catalog takes
 * the LGPL static one of each numbered series,
 * `ffmpeg-n<ffmpeg>-<commits>-g<hash>-linux64-lgpl-<series>.tar.xz`, one top folder, with the
 * release's `checksums.sha256` beside it. It has no libx264, libx265 or Xvid (those are GPL) and
 * encodes H.264 through OpenH264, VP8 and VP9, AV1 (libaom, SVT-AV1), AAC, Opus and MP3
 * (.claude/spikes/media-tools-findings.md section 4). It needs no library from the image.
 *
 * A version is the pair the file names, the ffmpeg version and the build hour joined by `+`, as
 * Python's is: 9.0.2+2026-11-09-12-42. The same ffmpeg version in another hour is another build and
 * another folder. GitHub keeps only the newest releases (37 on 2026-11-09, the oldest from
 * 2024-12-31), so an older tag can be gone from the vendor while its install stays in the cache.
 *
 * A version is looked up through GitHub's API, the release of its tag: one call answers for every
 * series in that release. Unauthenticated, the API allows 60 calls an hour from the hub's address,
 * so versions.ts keeps the answer, and a refusal (403 or 429) is unverified, never "not found".
 * Installing reads that release once, for the file's exact name and length, and downloads the
 * archive and `checksums.sha256` from the release's fixed addresses. The checksum comes from the
 * same release, so it proves integrity only, and nothing is signed.
 *
 * github.com/BtbN/FFmpeg-Builds answers with a redirect to github.com/FFmpeg-Builds/FFmpeg-Builds
 * (checked 2026-11-09), so the definition names the new address and the hub follows no redirect
 * across repositories. `bin/ffplay`, a third of the folder and no use in a sandbox, is dropped.
 */

const REPOSITORY = 'FFmpeg-Builds/FFmpeg-Builds';

const VERSION = /^([0-9]+\.[0-9]+(?:\.[0-9]+)?)\+([0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{2})$/;

// n9.0.2 or n10.0 (a series' first release has two parts); the commit suffix is git describe's and
// is absent on a build of the tag itself
const ASSET =
  /^ffmpeg-n([0-9]+\.[0-9]+(?:\.[0-9]+)?)(?:-[0-9]+-g[0-9a-f]+)?-linux64-lgpl-[0-9]+\.[0-9]+\.tar\.xz$/;

const TAG = /^autobuild-([0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{2})$/;

const partsOf = (version: string): { ffmpeg: string; hour: string } => {
  const [, ffmpeg = '', hour = ''] = VERSION.exec(version) ?? [];
  return { ffmpeg, hour };
};

// The LGPL static builds a release holds, as { name, ffmpeg version, length }.
const buildsIn = (
  body: unknown,
): Array<{ name: string; ffmpeg: string; hour: string; bytes: number | null }> => {
  const release = fieldsOf(body);
  const [, hour = ''] = TAG.exec(String(release?.['tag_name'])) ?? [];
  const assets = release?.['assets'];
  return (Array.isArray(assets) ? assets : []).flatMap((asset) => {
    const name = fieldsOf(asset)?.['name'];
    const size = fieldsOf(asset)?.['size'];
    const [, ffmpeg] = typeof name === 'string' ? (ASSET.exec(name) ?? []) : [];
    if (ffmpeg === undefined || hour === '' || typeof name !== 'string') return [];
    return [{ name, ffmpeg, hour, bytes: Number.isSafeInteger(size) ? Number(size) : null }];
  });
};

export const createFfmpegDefinition = ({
  api,
  site,
  assets,
}: {
  // GitHub's API: https://api.github.com
  api: string;
  // where release downloads are: https://github.com
  site: string;
  // where a release download redirects to: https://release-assets.githubusercontent.com
  assets: string;
}): ToolchainDefinition => {
  const releaseAt = (hour: string): string =>
    `${api}/repos/${REPOSITORY}/releases/tags/autobuild-${hour}`;
  return {
    name: 'ffmpeg',
    label: 'ffmpeg',
    vendor: "BtbN's FFmpeg-Builds on GitHub",
    origins: [new URL(api).origin, new URL(site).origin, new URL(assets).origin],
    versionPattern: VERSION,
    versionSource: {
      url: (version) => releaseAt(partsOf(version).hour),
      method: 'GET',
      listed: (body) => buildsIn(body).map(({ ffmpeg, hour }) => `${ffmpeg}+${hour}`),
    },
    release: async (version, get): Promise<Array<Archive>> => {
      const { ffmpeg, hour } = partsOf(version);
      const build = buildsIn(await get.json(releaseAt(hour))).find(
        (candidate) => candidate.ffmpeg === ffmpeg,
      );
      if (build === undefined) {
        throw new ToolchainsError(
          `BtbN's release autobuild-${hour} has no LGPL linux64 build of ffmpeg ${ffmpeg}`,
          'notFound',
          'versionNotFound',
        );
      }
      const folder = `${site}/${REPOSITORY}/releases/download/autobuild-${hour}`;
      const sums = await get.text(`${folder}/checksums.sha256`);
      return [
        {
          url: `${folder}/${build.name}`,
          checksum: sha256(
            checksumIn(sums, build.name, `BtbN's autobuild-${hour} checksums.sha256`),
          ),
          bytes: build.bytes,
          kind: 'tar.xz',
          strip: 1,
          member: null,
          into: '',
          drop: ['bin/ffplay'],
        },
      ];
    },
    binDirs: ['bin'],
    versionedPrograms: [
      { name: 'ffmpeg', path: 'bin/ffmpeg' },
      { name: 'ffprobe', path: 'bin/ffprobe' },
    ],
    environment: () => ({ env: {}, path: [] }),
    cacheHolds: null,
    launchNote: [
      "It is a static LGPL build: ffmpeg and ffprobe (no ffplay), nothing to install, no GPU. It has no libx264 or libx265; H.264 is `libopenh264`, and VP9 (`libvpx-vp9`), AV1 (`libsvtav1`), AAC, Opus and MP3 are there too. `ffmpeg -encoders` lists them. Version here is ffmpeg's number and the hour BtbN built it. Add `-y` to overwrite and `-hide_banner -loglevel error` for quiet output; a clip of seconds takes well under a second.",
      '  - Transcode to H.264 MP4 with AAC audio: `ffmpeg -y -i input.mov -c:v libopenh264 -b:v 2M -c:a aac -movflags +faststart output.mp4`',
      '  - Grab one frame as a PNG (the second at 1.5 s): `ffmpeg -y -ss 1.5 -i input.mp4 -frames:v 1 -update 1 frame.png`',
      '  - What a file holds: `ffprobe -v error -show_entries format=duration:stream=codec_name,width,height -of default=nw=1 input.mp4`',
      "  - To show the owner a frame, save it as PNG in your working directory (or /tmp) and call the share_image tool with its path; it shows images, not video, so grab frames to show a video's look.",
    ].join('\n'),
  };
};

export const ffmpeg = createFfmpegDefinition({
  api: 'https://api.github.com',
  site: 'https://github.com',
  assets: 'https://release-assets.githubusercontent.com',
});
