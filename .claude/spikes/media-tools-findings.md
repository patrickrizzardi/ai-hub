# Spike: Blender, Inkscape, ImageMagick and ffmpeg as toolchains inside the agent sandbox

<!-- cspell:words appimage AppImage appimages aom autobuild BtbN bwrap cdx clarkson coders dotsrc dpkg EEVEE EGL freedif freetype fribidi gallium gcc gnutls halifax harfbuzz hostname ICE jvs libaom libglvnd libgl libegl libice libsm libxt llvmpipe lgpl lvmpipe magick MSL MSVG MVG nluug nlnet numpy openh264 rwth squashfs svtav1 unsquashfs vansickle vpx xz zstd -->

For the engineer adding Blender, Inkscape, ImageMagick and ffmpeg to the Toolchains catalog
(`docs/toolchains.md`, `server/modules/toolchains/definition.ts`) so agents can run them headless
in their sandbox: render a `.blend`, convert SVG to PNG, resize and composite images, transcode and
grab frames. Every claim below comes from a run on 2026-11-09 in the `media-tools-spike` worktree
(`media-tools-spike-bbe2cf67`), in one-off `docker run` containers started with the server's
`security_opt` (`seccomp.json`, `apparmor=unconfined`, `systempaths=unconfined`), user `bun`, on
throwaway images built from `ai-hub:latest` (`oven/bun:1.4.4`, Debian 13, x86_64 glibc, 1,163,546,434
bytes). The host was loaded (load average 9 to 13 on 16 cores), so wall times are upper bounds.

Versions run: Blender 5.2.3 LTS, Inkscape 1.4.4, ImageMagick 7.1.2-35 (Q16-HDRI, gcc AppImage),
ffmpeg n9.0.2-48-gd4070a14ce from BtbN's `autobuild-2026-11-09-12-42` (GPL and LGPL builds; John Van
Sickle's 7.0.2 static for comparison).

Every sandbox run used the production recipe: `sandboxArgs` from `server/modules/sandbox/bwrap.ts`
with a real `openEgress` proxy and relay, called by `sandbox-run.ts` (the earlier spike's runner,
unchanged; `confinedSpawn` itself is not called because it needs the Claude CLI and a token). It
gives a fresh scratch HOME at `/home/bun`, its own `/tmp`, the project folder read-write, and the
tool's folder `--ro-bind`ed at its own path (`/toolchains/<name>/<version>`) and put on PATH. A
write into the tool's folder failed with `Read-only file system` (checked on ffmpeg).

The parallel Chromium build adds 46 Debian packages (variant A of
`.claude/spikes/screenshot-findings.md`; the `screenshot-spike` worktree's file). I rebuilt that
exact layer as `ai-hub-spike-media:chrome` (1,477,314,073 bytes, +313.8 MB, 46 packages) and ran
`ldd` against both the bare image and the image with that layer, so each tool's table below says
what the layer already covers.

## Verdict

- **ffmpeg: drops into the contract as-is, once xz is unpacked.** BtbN's static build needs no
  library at all (`ldd` clean on the bare image) and ran every task in the sandbox from a read-only
  folder in 40 to 130 ms each. The only gap is the archive format: `.tar.xz`, and the image has no
  `xz`. Pick the **BtbN n9.0 LGPL build** (136 MB, 423 MB unpacked) unless agents must make H.264
  with libx264 or HEVC with libx265, which only the GPL build has; the LGPL build still encodes
  H.264 through OpenH264, VP8/VP9, AV1 (libaom, SVT-AV1), AAC, Opus and MP3. John Van Sickle's
  build is stale (7.0.2, August 2024), GPL only, md5 only.
- **Blender: toolchain, with two shared changes (xz, a mirror) and a Debian package or two.** It
  ran Cycles CPU in 2.5 s and EEVEE through Mesa llvmpipe in about 26 s cold, headless, with HOME
  read-only or missing. Its main binary needs `libGL.so.1`, `libICE`, `libSM` that neither the image nor
  the Chromium layer has, plus `libEGL.so.1` for EEVEE. On top of the Chromium layer that is
  +7.0 MB (Cycles) and +1.7 MB more (EEVEE); on the bare image the same `libgl1` pulls Mesa and LLVM
  and costs +300 MB. **Blender's official host `download.blender.org` answers the hub's `fetch` with a
  Cloudflare challenge (403, `cf-mitigated: challenge`)**; its mirrors serve the identical files and
  `.sha256` files and answered 200. Debian's package is 4.3.2 against 5.2.3 and pulls 287 packages
  (860 MB installed), so it is not the alternative.
- **Inkscape: toolchain, but it needs the most contract work; apt is the fallback.** The AppImage
  bundles its own glibc and libraries, so it ran on the bare image with no library added, and
  needs only a font package (`fonts-dejavu-core`, +6.3 MB): without fonts, text silently renders as
  nothing with exit 0. The contract needs: AppImage unpacking (`unsquashfs`, not `--appimage-extract`),
  a program alias (`inkscape` must be a link to the install's `AppRun`), tolerance for the 70 hard links
  `unsquashfs` produces (`checkTree` refuses them today), and two absolute symlinks dropped.
  The sha256 is free text on an HTML page. Debian's Inkscape (1.4.0, `1.4-6`) works in the sandbox with
  no contract change but adds 131 packages and **+524 MB** to the image on top of the Chromium layer.
- **ImageMagick: an image apt package, not a toolchain.** Debian 13's `imagemagick` (7.1.1.43,
  security-patched `+deb13u14`) ran the same resize, composite and annotate task in the sandbox, is 32
  packages and +53 MB on the Chromium layer, and needs no installer change. The vendor AppImage
  (7.1.2-35) works but still needs fontconfig, freetype, fribidi and harfbuzz from the image (+15.7 MB),
  plus AppImage unpacking, plus a policy overlay, to buy one point release. **Either way ship a restrictive
  `policy.xml`:** the vendor's default let `label:@/etc/hostname` read a file, let `msl:` write one, let
  an `https:` URL be fetched and rendered SVG through its internal renderer; Debian's blocks `@file` and
  URLs but still ran an MSL script that wrote a file. With apt the policy is one `COPY` in the Dockerfile.
  Agents use Inkscape for SVG.
- **Shared installer changes** (details in §6): per-archive format (gzip today; add xz and
  AppImage-squashfs), `xz-utils` and `squashfs-tools` in the image (+4.1 MB together, measured),
  a way for a definition to name program aliases and to drop absolute symlinks, a hard-link allowance
  for squashfs-sourced trees, a checksum source that is an HTML page (Inkscape) or a JSON digest
  (GitHub), and origins for Blender's mirrors. Sizes and limits fit as they are: every tree unpacks to
  3.1 to 3.6 times its download, under the installer's 10 times cap and 2 minute limit.
- **Fonts for the whole set:** the image carries none. Inkscape, ImageMagick and ffmpeg's `drawtext`
  need `fonts-dejavu-core` (2.3 MB) or similar; the Chromium work may add its own, so decide once.

## 1. Official source, checksum, archive

| tool                             | official download (what I used)                                                                                                                                                                                                                                        | version lookup                                                                                                                                                                                                      | download                                            | unpacked                                                                               | checksum                                                                                                                                                                                                                                     |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Blender 5.2.3 LTS                | `https://download.blender.org/release/Blender5.2/blender-5.2.3-linux-x64.tar.xz` (official, **challenge-blocked from this host**); fetched from mirror `https://ftp.nluug.nl/pub/graphics/blender/release/Blender5.2/blender-5.2.3-linux-x64.tar.xz`                   | directory listing of `.../release/` then `.../release/Blender<major.minor>/` on a mirror (official listing is blocked too). Newest dirs: 4.5, 5.0, 5.1, 5.2                                                         | 385,331,224 B (367.5 MiB) in 15 s                   | 1,194 MB du, 1,186 MiB of tar; top folder `blender-5.2.3-linux-x64/` (strip 1)         | `.../Blender5.2/blender-5.2.3.sha256`, `<64 hex>  <file>` lines for every platform; `checksumIn` parses it as is. Same hash from five mirrors (nluug, dotsrc, rwth-aachen, freedif, clarkson); matched the file                              |
| Inkscape 1.4.4                   | `https://inkscape.org/gallery/item/59506/Inkscape-1.4.4.AppImage` redirects (302) to `https://media.inkscape.org/dl/resources/file/Inkscape-1.4.4.AppImage`                                                                                                            | scrape `https://inkscape.org/release/` (links `/release/inkscape-1.4.4/`), then `.../release/inkscape-1.4.4/gnulinux/appimage/dl/`, which holds the gallery link                                                    | 120,236,536 B (114.7 MiB), 2 s                      | 428 MB, 7,132 files, 58 symlinks                                                       | **only in HTML**: the download page has `<p>sha256sum: d217fe05...</p>` under "Important Notes" (1.4.3 and 1.4.2 pages say `sha256:` instead), plus a detached GPG `.sig` under `media.inkscape.org/media/resources/sigs/`. Matched the file |
| ImageMagick 7.1.2-35             | `https://github.com/ImageMagick/ImageMagick/releases/download/7.1.2-35/ImageMagick-7.1.2-35-gcc-x86_64.AppImage` (clang variant also published). imagemagick.org's own download page showed no link in static HTML; the binaries are these GitHub release assets       | GitHub API `releases/latest`, `releases?per_page=`; or HEAD `.../releases/download/<ver>/ImageMagick-<ver>-gcc-x86_64.AppImage` (200 for 7.1.2-30 and -34, 404 for 7.1.2-0 and 7.1.1-x)                             | 33,352,184 B, 1 s                                   | 102 MB, 421 files                                                                      | GitHub's asset `digest: "sha256:f111044e..."` in the API JSON, computed by GitHub, not the vendor. No checksum file, no signature (the other assets are `.cdx.json` SBOMs). Matched the file                                                 |
| ffmpeg n9.0.2 (BtbN)             | `https://github.com/BtbN/FFmpeg-Builds/releases/download/autobuild-2026-11-09-12-42/ffmpeg-n9.0.2-48-gd4070a14ce-linux64-lgpl-9.0.tar.xz` (also `-gpl-9.0`). ffmpeg.org publishes no binaries; its download page's "Linux Static Builds" section links BtbN's releases | GitHub API `releases?per_page=100` (37 releases, oldest `autobuild-2024-12-31-13-02`, so old tags are pruned); rolling tag `latest` with `ffmpeg-n9.0-latest-linux64-lgpl-9.0.tar.xz`, `n8.1` and `master` variants | LGPL 135,663,528 B in 3 s; GPL 152,712,972 B in 2 s | LGPL 423 MB, GPL 516 MB (three binaries each, 140 to 175 MB apiece, `ffplay` included) | `checksums.sha256` in the same release, `<64 hex>  <file>`, `checksumIn` parses it; GitHub's `digest` agrees. Both matched                                                                                                                   |
| ffmpeg 7.0.2 (johnvansickle.com) | `https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-amd64-static.tar.xz`, file dated 2024-08-24                                                                                                                                                                  | the page says `release: 7.0.2`                                                                                                                                                                                      | 41,888,096 B                                        | 162 MB (ffmpeg, ffprobe, no ffplay)                                                    | `.md5` file only: `7fa72b65...`; no sha256, no signature                                                                                                                                                                                     |

- All checksums prove integrity only, as in the earlier spike: whoever can change the archive on
  the host can change the checksum beside it. For Blender, comparing the same `.sha256` across
  independent mirrors adds a little (done here by hand, not by the hub); Inkscape's GPG signature
  and nothing else is a signature.
- Blender's challenge: `curl` and Bun `fetch`, with the default user agent or a Firefox one, got 403
  with `cf-mitigated: challenge` on every `download.blender.org` URL (the file, the `.sha256`, the
  directory); `www.blender.org/download/release/.../` answers 200 but is an HTML page. I cannot say
  whether it is this host's address or all non-browser clients; either way the definition's `origins`
  list has to name mirrors, and the vendor's `.sha256` has to come from the same mirror family.
  Mirrors are volunteer hosts blender.org lists, not the vendor's own.
- BtbN's version string is a build, not a release: `n9.0.2-48-gd4070a14ce` inside a tag
  `autobuild-2026-11-09-12-42`. A catalog version would be the tag (the file name is derived from it by
  listing the release's assets), and a tag can be pruned from GitHub later.
- Inkscape: version-derived URL works only for the newest. `media.inkscape.org/dl/resources/file/Inkscape-1.4.3.AppImage`
  is a 404; 1.4.3 and 1.4.2 are gallery items with git-hash names (`gallery/item/58919/Inkscape-0d15f75-x86_64.AppImage`),
  so every older version needs the page scrape for its gallery link.
- inkscape.org itself answered 502 or timed out for the first 20 minutes of the spike, then
  recovered; a definition needs retry behavior.

## 2. Archive format and unpacking

The installer today decompresses gzip in the hub (`createGunzip`), counts the bytes, and feeds GNU tar's
stdin (`install.ts`). The image has `tar` 1.35 and `gzip`, no `xz`, `unzip`, `bzip2`, `zstd` or `unsquashfs`.

- **`.tar.xz` (Blender, both ffmpeg builds):** `tar -xJf` in the bare image fails at once (`xz: Cannot
exec`, `tar: Error is not recoverable`; `xz-test.txt`). With `xz-utils` installed (image +4.1 MB
  together with `squashfs-tools`; xz-utils alone is 1,424 KiB installed): ffmpeg LGPL 1.2 to 1.5 s,
  **Blender 14.5 s** as `xz -dc | tar -x` (13.1 s on the host), single-threaded, under load. Node's `zlib`
  and Bun have no xz, so a child process is the way: `xz -dc` in front of tar, with the byte count
  between them, which keeps the installer's bomb cap (ratio 10, 2 min). The real ratios are 3.1 (Blender
  1,186 MiB from 367.5 MiB), 3.3 and 3.5 (ffmpeg).
- **AppImage (Inkscape, ImageMagick):** both are type-2 images (ELF runtime, then a zstd squashfs;
  block size 131072). Two ways to unpack:
  - `./X.AppImage --appimage-extract`, in a one-off container as user `bun` with no FUSE: worked,
    168 ms (ImageMagick) and 1,041 ms (Inkscape), and the result matched the squashfs route. It
    **executes the vendor's runtime binary on the hub at install time**, outside any sandbox, on a
    file the hub just downloaded; the checksum is the only thing between a changed download and
    code running as the hub's user. Do not use it.
  - Read the squashfs offset from the ELF header (`e_shoff + e_shentsize * e_shnum`, 944,632 for both
    files; `appimage-offset.py` checks the `hsqs` magic there) and run `unsquashfs -o <offset> -d
    <dir> <file>`: 54 ms and 307 ms. It executes nothing from the image. It needs `squashfs-tools`
    (Debian 13 has 4.6.1 with zstd; installed size 494 KiB + `liblzo2-2` 173 KiB), which is not in the
    image. A `.sig`/hash check still comes first.
- **What `checkTree` says about each tree** (`check-trees.txt`; the installer's own function):
  Blender, both ffmpeg builds and ImageMagick **pass**. **Inkscape is refused**: 70 files have more than
  one name (hard links in the squashfs, mostly under `usr/lib/python3.9/distutils/`), and two symlinks are
  absolute (`lib64/ld-linux-x86-64.so.2 -> /lib/x86_64-linux-gnu/ld-2.31.so`,
  `usr/lib/python3.8/sitecustomize.py -> /etc/python3.8/sitecustomize.py`, both dangling in the image).
  The absolute links fit the existing `drop` list. The hard links need a rule: a squashfs can only hard-link
  files inside itself, so a squashfs-sourced tree cannot hold a name outside the tree, and `checkTree`'s
  reason for refusing them (tar's other name could be outside) does not apply; the other way is to break each into a copy.
  No setuid, setgid or world-writable entry in any tree, no device or fifo.
- ImageMagick's AppImage has no hard links and no absolute symlinks.

## 3. Libraries and image growth

`ldd` on each main binary, in the bare image and in the image with the Chromium layer
(`ldd-base.txt`, `ldd-chrome.txt`, `ldd-blender-egl.txt`).

| tool                                                | missing on the bare `ai-hub:latest`                                                                                                                   | still missing with the Chromium layer                                               | Debian packages that provide the rest                                                                                                                                                        |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ffmpeg (both builds, `ffmpeg`, `ffprobe`, `ffplay`) | none, static                                                                                                                                          | none                                                                                | none                                                                                                                                                                                         |
| Blender `blender`                                   | `libGL.so.1`, `libICE.so.6`, `libSM.so.6`, `libX11.so.6`, `libXext.so.6`, `libXfixes.so.3`, `libXi.so.6`, `libXrender.so.1`, `libxkbcommon.so.0`      | **`libGL.so.1`, `libICE.so.6`, `libSM.so.6`**                                       | `libgl1` (`libglvnd0`, `libglx0`), `libice6`, `libsm6`; for the Python `MaterialX` module only `libxt6t64`; **EEVEE adds `libEGL.so.1`**: `libegl1`, `libegl-mesa0` (+ `libwayland-client0`) |
| ImageMagick `usr/bin/magick` and `libMagickCore`    | `libX11.so.6`, `libfontconfig.so.1`, `libfreetype.so.6`, `libfribidi.so.0`, `libharfbuzz.so.0`                                                        | **`libfontconfig.so.1`, `libfreetype.so.6`, `libfribidi.so.0`, `libharfbuzz.so.0`** | `libfontconfig1`, `libfreetype6`, `libfribidi0`, `libharfbuzz0b` (+ `libpng16-16t64`, `libgraphite2-3`, `fontconfig-config`) and fonts                                                       |
| Inkscape AppImage                                   | none: `AppRun` starts the bundled `ld-linux-x86-64.so.2` with the bundled `lib/x86_64-linux-gnu` and `usr/lib` (Ubuntu 20.04, glibc 2.31, Python 3.8) | none                                                                                | **fonts only**: `fonts-dejavu-core` (+ `fonts-dejavu-mono` pulled in)                                                                                                                        |

Measured image growth (`docker image inspect .Size`, bytes; `sizes.sh`, `build-extras.txt`):

| image                                                                 | bytes         | over `ai-hub:latest` | over the Chromium layer |
| --------------------------------------------------------------------- | ------------- | -------------------- | ----------------------- |
| Chromium layer (variant A, 46 packages)                               | 1,477,314,073 | +313.8 MB            |                         |
| Blender libs on the bare image (46 packages, mostly Mesa and LLVM)    | 1,463,601,703 | +300.1 MB            |                         |
| Blender libs on the Chromium layer (13 packages)                      | 1,484,326,375 |                      | **+7.0 MB**             |
| the same plus `libegl1`, `libegl-mesa0`, `libwayland-client0` (EEVEE) | 1,486,025,723 |                      | **+8.7 MB**             |
| ImageMagick libs + fonts on the bare image                            | 1,191,799,908 | +28.3 MB             |                         |
| ImageMagick libs + fonts on the Chromium layer (9 packages)           | 1,493,018,339 |                      | **+15.7 MB**            |
| `fonts-dejavu-core` (+ mono) on the bare image, for Inkscape          | 1,169,888,838 | +6.3 MB              |                         |
| `xz-utils` + `squashfs-tools` (+ `liblzo2-2`)                         | 1,167,677,355 | +4.1 MB              |                         |
| Debian `imagemagick` + fonts on the Chromium layer (32 packages)      | 1,530,734,274 |                      | +53.4 MB                |
| Debian `inkscape` + fonts on the Chromium layer (131 packages)        | 2,001,033,249 |                      | **+523.7 MB**           |

- **Why Blender costs 300 MB on the bare image:** `libgl1` depends on `libglx0`, which depends on
  `libglx-mesa0`, which pulls `mesa-libgallium`, `libllvm19` (126.7 MB), `libz3-4` (27.1 MB). That is the
  Chromium layer's dependency chain too (`libgbm1` to `mesa-libgallium`), so with the layer in place
  the same libraries are shared and the cost falls to the 13 small packages (`gl-deps.txt`). The Chromium
  work's variant B (`libgbm1` forced in without Mesa, +38 MB) would, by inference (not run), take the layer's
  Mesa away from Blender again: `libGL.so.1` would then drag in Mesa and LLVM on its own. Decide the two together.
- Blender's other `not found` entries in `ldd` are not needed for headless runs: the `PyMaterialX*`
  modules find each other through their own paths, `libOpenGL`, `libze_loader`, `libcuda`,
  `libamdhip64` are GPU backends it loads on demand, `libncursesw` and `libpanelw` belong to Python's `curses`.
- Debian's own packages for comparison (`apt-versions.txt`, `apt-sizes.txt`; simulated installs
  with `--no-install-recommends`): blender 4.3.2 (287 packages, 860 MB installed, with the Chromium layer),
  inkscape 1.4-6 (131, 330 MB), imagemagick 7.1.1.43+deb13u14 (32, 30 MB), ffmpeg 7.1.5 (153, 220 MB).

## 4. Runs in the sandbox, read-only and headless

Wall times are one run each on the loaded host. Output PNGs were opened and looked at; samples are in
`media-tools/samples/`.

### Blender 5.2.3 (`blender-task.sh`, `blender-home-task.sh`)

Image `blender-egl` (Chromium layer + `libgl1`... + `libegl1`/`libegl-mesa0`); folder `/toolchains/blender/5.2.3` read-only, `blender` on PATH.

| task                                                                                     | result                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `blender -b --factory-startup -noaudio --version`                                        | `Blender 5.2.3 LTS`, 93 to 122 ms                                                                                                                                                                                                                                                                                                           |
| bundled Python                                                                           | works: Python 3.13.13, `numpy 2.3.4`, `ssl` import                                                                                                                                                                                                                                                                                          |
| Cycles CPU, default cube, 320x240, 8 samples, no denoise, `-t 4`                         | PNG written, **2.5 s** (`blender-cycles.png`, a grey cube on a grey ground, as expected)                                                                                                                                                                                                                                                    |
| `blender-egl`, EEVEE (`BLENDER_EEVEE`, `taa_render_samples=8`)                           | **works through Mesa llvmpipe, no environment variable**, PNG written, **25.6 to 26.8 s** (`blender-eevee.png`, same cube). Three `EGL Error 0x3009 EGL_BAD_MATCH` lines print and do no harm. The time is mostly shader compilation on llvmpipe with a cold shader cache: Mesa's cache lands in HOME, which is a fresh scratch each launch |
| the same EEVEE run on the image **without** `libegl1`                                    | `Couldn't open libEGL.so.1`, `Aborted (core dumped)`, exit 134 (2.3 s)                                                                                                                                                                                                                                                                      |
| HOME read-only (`HOME=/toolchains/blender/5.2.3`) and HOME missing (`HOME=/nonexistent`) | Cycles render succeeds both ways, 4.3 s and 4.1 s. **No writable config dir needed.** With the scratch HOME and no `--factory-startup`, nothing was written under `~/.config` either                                                                                                                                                        |
| open and render a saved `.blend` (`blender -b scene.blend -E CYCLES -o ... -f 1`)        | renders, `blend-render-0001.png` written                                                                                                                                                                                                                                                                                                    |

- Thread count: Blender uses all cores unless `-t` is given; every run here passed `-t 4`.
- A default `.blend` renders at 1920x1080 and 128 samples, so a definition's `launchNote` should
  tell agents to set resolution and samples. I never ran that size.
- `render.py` shows the 5.x engine ids: `BLENDER_EEVEE`, `BLENDER_WORKBENCH`, `CYCLES` (`-E help`).
- Blender needs no network, so the sandbox's missing DNS does not matter to it.

### Inkscape 1.4.4 AppImage (`ink-task.sh`, `run-ink.sh`)

Folder `/toolchains/inkscape/1.4.4` read-only; `inkscape` is a symlink to its `AppRun` placed on
PATH (the symlink is what a definition would have to provide: `AppRun` takes its program name from
`$0`'s basename and its home from `readlink -f`, so a link named `inkscape` works).

| task                                                                                                                  | result                                                                                                                                                                                                                                                            |
| --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inkscape --version`                                                                                                  | `Inkscape 1.4.4 (dcaf3e7, 2026-05-05)`, 64 to 109 ms. It prints `Setting _INKSCAPE_GC=disable as a workaround for broken libgc` and `Unable to init server: Could not connect: Connection refused` (GTK, no display) on every call; both are stderr noise, exit 0 |
| `--export-type=png --export-width=800 --export-filename=out.png t.svg` (400x200 SVG, rect, circle, two text elements) | **works on the bare image plus `fonts-dejavu-core`**: 25,062 B PNG, 800x400, text rendered in DejaVu Sans, 338 ms (`inkscape-800.png`)                                                                                                                            |
| the same on the bare image **with no fonts**                                                                          | exit 0, 350 ms, **no text at all**, rectangle and circle only (`inkscape-nofonts-800.png`), with `Pango-CRITICAL ... PANGO_IS_FONT` lines on stderr. A silent failure                                                                                             |
| font not installed (`Comic Neue`)                                                                                     | exit 0; falls back to the default font (12,327 B PNG)                                                                                                                                                                                                             |
| config                                                                                                                | writes `~/.config/inkscape/{ui,templates,keys}` into the scratch HOME                                                                                                                                                                                             |
| the apt Inkscape 1.4 on the Chromium layer                                                                            | same PNG byte for byte (25,062 B), 209 ms, no library work; `Failed to wrap object of type 'PangoFT2FontMap'` warnings only                                                                                                                                       |

- **Fonts:** the AppImage sets `FONTCONFIG_FILE` to its own `etc/fonts/fonts.conf`, which reads `/usr/share/fonts`
  of the image. Fonts are the image's job. The default generic `Sans` resolved to DejaVu Sans.
- The AppImage's Python 3.8 and the extension scripts were not exercised.
- It runs the bundled glibc 2.31 through `AppRun`'s `exec lib/x86_64-linux-gnu/ld-linux-x86-64.so.2 ...`.
  `AppRun` needs `/bin/sh` and `readlink`, both present in the sandbox.

### ImageMagick 7.1.2-35 AppImage (`im-task.sh`, `im-policy-task.sh`, `im-apt-task.sh`)

Folder `/toolchains/imagemagick/7.1.2-35` (the unpacked `usr/` tree); `usr/bin` on PATH. No `AppRun`:
`usr/bin/magick` has `RUNPATH $ORIGIN/../lib`, so it finds its libraries, and `MAGICK_CONFIGURE_PATH`
(`usr/etc/ImageMagick-7`, `usr/lib/ImageMagick-7.1.2/config-Q16HDRI`, `usr/share/ImageMagick-7`) is
what `AppRun` sets. Without it, `magick` runs but warns `UnableToOpenConfigureFile colors.xml`.
`MAGICK_*` is not in `isReservedEnvName`, so a definition's `environment` can set it from `install`.
There are no loadable coder modules (`lib/ImageMagick-7.1.2/` holds only `config-Q16HDRI`); the coders are built in.

| task                                                                                                                              | result                                                                                                                                                                                           |
| --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `magick -version`                                                                                                                 | `ImageMagick 7.1.2-35 Q16-HDRI x86_64`, 15 ms; delegates `bzlib djvu fontconfig freetype heic jbig jng jp2 jpeg lcms lqr lzma openexr png raqm tiff webp x xml zlib` (no `rsvg`, no ghostscript) |
| make a gradient, resize to 200 px wide, composite a 120 px badge `southeast`, annotate `Hello, hub` with `-font DejaVu-Sans-Bold` | all work, 17 to 61 ms each (`imagemagick-annotate.png`); `magick -list font` found DejaVu through fontconfig                                                                                     |

Security, SVG and policy (`im-policy-run.txt`, same battery under the vendor's policy and under
`im-policy.xml`, a 30-line policy of ours placed first on `MAGICK_CONFIGURE_PATH`):

| input                                      | vendor policy (the only active rule is `Undefined rights=none`; the examples in the file are comments) | our `policy.xml`                                       |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| plain SVG with text                        | **converted** by the built-in renderer (`svg.png`)                                                     | refused: `not authorized by the security policy 'SVG'` |
| `msvg:`                                    | converted                                                                                              | refused (`MSVG`)                                       |
| SVG with `<image href="/etc/hostname">`    | tried to read `/etc/hostname` as an image (`no decode delegate`)                                       | refused at the SVG coder                               |
| `msl:evil.msl` (script that writes a file) | **ran and wrote the file**                                                                             | refused (`MSL`)                                        |
| `label:@/etc/hostname`                     | **rendered the file's text into a PNG**                                                                | refused: `FileToString ... @*` path rule               |
| `https://example.com/x.png`                | **fetched** (a download through the egress proxy; then `no decode delegate`)                           | refused (`HTTPS`)                                      |
| resize, label, `xc:`, `gradient:` on PNG   | works                                                                                                  | works                                                  |

- Even the vendor AppImage is hardened by one thing: `text:/etc/hostname` was refused with `explicit coder not allowed`
  (`StrictReadImage`), but `label:@file`, `msl:`, URLs and SVG were not.
- Our policy: resource limits; `delegate`, `filter` and the paths `-`, `@*`, `|*`, `/etc/*`, `/proc/*`,
  `/sys/*`, `*../*` denied; coder `*` denied, then `read|write` for `PNG*`, `JPEG`, `JPG`, `GIF`, `WEBP`, `TIFF`, `TIF`, `BMP`, `ICO`, `PNM`,
  `PPM`, `PGM`, `PBM`, `HEIC`, `AVIF` and `read` for `XC`, `GRADIENT`, `CANVAS`, `PLASMA`, `PATTERN`, `LABEL`, `CAPTION`. `magick -list policy` shows ours
  first when listed first on `MAGICK_CONFIGURE_PATH`; the vendor's `policy.xml` after it did not undo it.
- **Where a policy can live with the vendor build:** `MAGICK_CONFIGURE_PATH` can point anywhere, but the
  toolchain folder is the vendor's read-only archive, and the sandbox binds nothing of the hub's own tree.
  Either the installer writes an overlay file into the install before it is frozen (replace `usr/etc/ImageMagick-7/policy.xml`),
  or the hub binds a hub-owned folder read-only. The overlay is simpler and keeps the policy inside the verified tree's version folder.
  With Debian's package it is a `COPY` onto `/etc/ImageMagick-7/policy.xml` in the Dockerfile.
- **Debian's ImageMagick 7.1.1-43** (`im-apt-run.txt`): Debian's active policy denies `@*`, `URL`, `HTTP`, `HTTPS`, and `Undefined`; it
  blocked `label:@file` and the URL fetch, but the **MSL script still wrote its file**; SVG goes through the
  `rsvg-convert` delegate, which is not installed under `--no-install-recommends` (`delegate failed`), so SVG is refused by accident rather than by policy. resize, composite and
  annotate all worked. So Debian's default is better than the vendor's and still not enough.
- If the vendor AppImage is used, agents and the definition's `launchNote` must say: use Inkscape for SVG, not `magick`.

### ffmpeg n9.0.2 (`ffmpeg-task.sh`, `run-ffmpeg.sh`, `ffmpeg-run.txt`)

Folder `/toolchains/ffmpeg-<gpl|lgpl>/9.0.2` read-only, `bin` on PATH, image `ai-hub-spike-media:chrome` (no
library needed, so any image works).

| step (3 s, 640x360, 24 fps `testsrc` plus a `sine` track)                                                            | GPL build                                       | LGPL build       |
| -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ---------------- |
| `-f lavfi -i testsrc ... -c:v mpeg4 -c:a aac src.mp4`                                                                | 118 ms                                          | 68 ms            |
| transcode to H.264 MP4 (`libx264 -preset veryfast -crf 23` on GPL; `libopenh264 -b:v 1M` on LGPL), AAC, `+faststart` | 105 ms, 54,000 B                                | 66 ms, 146,403 B |
| PNG frame grab at 1.5 s (`-ss 1.5 -frames:v 1`)                                                                      | 45 ms, 29,845 B                                 | 34 ms, 32,445 B  |
| 1 s of VP9 (`libvpx-vp9 -deadline realtime`), 1 s of AV1 (`libsvtav1 -preset 10`)                                    | 111 ms, 133 ms                                  | 60 ms, 71 ms     |
| `ffprobe` of each output                                                                                             | `h264`, `vp9`, `av1`, correct size and duration | same             |

The grabbed frame is the colour-bar test card (`ffmpeg-gpl-frame.png`, `ffmpeg-lgpl-frame.png`).
Encoders present (`-encoders`): **GPL:** `libx264`, `libx264rgb`, `libx265`, `libopenh264`, `libvpx`, `libvpx-vp9`, `libaom-av1`, `libsvtav1`, `libjxl`,
`libwebp`, `aac`, `libmp3lame`, `libopus` (566 decoders). **LGPL:** the same minus `libx264`, `libx264rgb`, `libx265` (556 decoders). `ffmpeg` binaries are 140 to 175 MB each because they are static with
everything linked in; `ffplay` is unneeded in a sandbox and is about a third of each folder, so a definition could
drop it (`drop` runs after the unpack) to save about 175 MB (GPL) or 143 MB (LGPL) unpacked.
`drawtext` was not run; it needs a font file or fontconfig fonts from the image.

## 5. Licensing

Stated only, not advice.

- **Blender:** the tarball's `copyright.txt` says it is subject to the GNU GPL; its `license/` folder holds `license.md`, `licenses.json` and SPDX files.
- **Inkscape:** GPL, per the project; the AppImage tree carries third-party package copyright files, and I did not open a project licence file in it.
- **ImageMagick:** the ImageMagick License (`usr/share/doc/ImageMagick-7/LICENSE`, Apache-style terms).
- **ffmpeg:** BtbN's GPL build is `--enable-gpl --enable-version3`, `ffmpeg -L` says GNU GPL v3 or later. The LGPL build is
  `--enable-version3` without `--enable-gpl`, and `ffmpeg -L` says GNU **Lesser** GPL v3 or later; it has no libx264, libx265 or Xvid. John Van Sickle's build is GPL v3 only. The LGPL build still contains `libopenh264`.

## 6. What the contract needs

Against `docs/toolchains.md` and `definition.ts` as they stand in this worktree.

| need                      | blender                                                        | inkscape                                                              | imagemagick (if a toolchain)                          | ffmpeg                                              | contract today                                                                                                                                                                                                   |
| ------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| archive format            | `.tar.xz`                                                      | AppImage                                                              | AppImage                                              | `.tar.xz`                                           | `Archive` has `strip`, `member`, `drop`; the install path is gzip-only (`createGunzip`) and the docs say every archive the catalog takes is a `.tar.gz`. Needs a per-archive `format` (`gzip`, `xz`, `appimage`) |
| image tools               | `xz-utils`                                                     | `squashfs-tools`                                                      | `squashfs-tools`                                      | `xz-utils`                                          | image has neither (+4.1 MB for both)                                                                                                                                                                             |
| checksum source           | `checksumIn` on a mirror's `.sha256`                           | scrape HTML for `sha256sum:` or `sha256:`                             | JSON `digest` from GitHub's API                       | `checksumIn` on `checksums.sha256`                  | `release()` already runs arbitrary code with a `VendorGet`; HTML and JSON are code, not contract. Python's definition already uses a vendor JSON                                                                 |
| origins                   | mirror(s): `ftp.nluug.nl` etc.; **not** `download.blender.org` | `inkscape.org`, `media.inkscape.org`                                  | `github.com`, `api.github.com`, release-assets host   | `github.com`, `api.github.com`, release-assets host | per-definition origins, HTTPS only: fits                                                                                                                                                                         |
| main program on PATH      | `blender` at the install root: `binDirs: ['.']`                | `inkscape` is **not** a file in the tree: `AppRun` is. Needs an alias | `usr/bin/magick`: `binDirs: ['usr/bin']`              | `bin/ffmpeg`, `bin/ffprobe`                         | `binDirs` and `versionedPrograms` only name existing paths, and the plain name comes only from a `binDirs` folder. Needs a way to put a link named `inkscape` to `AppRun` on PATH                                |
| environment               | none                                                           | none (`AppRun` sets its own)                                          | `MAGICK_HOME`, `MAGICK_CONFIGURE_PATH` from `install` | none                                                | `environment({ install, cache })` fits; `MAGICK_*` is not reserved                                                                                                                                               |
| files the definition adds | none                                                           | none                                                                  | a `policy.xml` into the install                       | none                                                | none: needs an overlay step before the freeze (not needed if ImageMagick is an apt package)                                                                                                                      |
| tree check                | passes                                                         | refuses 70 hard links and 2 absolute symlinks                         | passes                                                | passes                                              | `drop` for the two links; a hard-link rule for squashfs-sourced trees                                                                                                                                            |
| cache folder              | none needed (Blender wrote nothing)                            | none                                                                  | none                                                  | none                                                | the cache is per launch or per project, unused here: fine                                                                                                                                                        |
| image libraries           | `libgl1`, `libice6`, `libsm6`, `libegl1`, `libegl-mesa0`       | fonts                                                                 | fontconfig, freetype, fribidi, harfbuzz, fonts        | none                                                | the earlier spike put `libatomic1` in the image the same way                                                                                                                                                     |

- **Per-launch HOME:** none of the four needs a writable cache. Blender wrote nothing even in the scratch HOME; Inkscape
  writes `~/.config/inkscape` there and loses it at exit; ImageMagick and ffmpeg write nothing. Blender's cold EEVEE
  shader compile (about 26 s) is the one cost a persistent cache would save, via `MESA_SHADER_CACHE_DIR` in the project cache. Not tried.
- **Sizes against the installer's caps:** Blender 1,186 MiB of tar from 367.5 MiB is 3.2 times; the 10 times cap and 2 minute limit hold. The
  cache volume holds Blender 1.2 GB, Inkscape 428 MB, ffmpeg 423 or 516 MB, ImageMagick 102 MB.
- **Hub-never-runs-it rule:** the Inkscape and ImageMagick AppImages must not be run unconfined to unpack (the squashfs route avoids it), and the
  hub's version probe has to run inside a sandbox, as the earlier spike said. Inkscape's `AppRun` writes nothing into its folder.

## Repository notes (not fixed)

- `docs/toolchains.md` says every archive the catalog takes is a `.tar.gz`. That sentence stops being true with
  Blender or ffmpeg, and its image section lists only `libatomic1`, `gcc` and `libc6-dev`.
- `ldd` against a lone bundled `.so` reports siblings as `not found` (PyMaterialX in Blender); only the
  main binaries' results are the real list.

## 8. The built toolchains: real installs, prompt commands, the ImageMagick proof

Run on 2026-11-09 in the `media-toolchains` worktree, on an image built from its Dockerfile
(`ai-hub-media-wt`, throwaway). For each of ffmpeg, Blender and Inkscape: `versionChecker`, then
`installer().install` of the catalog's own definition against the real vendors, then a sandbox built
the way a launch builds it (`launchLayout`, `toolchainsBlock`, `makeLaunchHome`, `sandboxArgs`,
`openEgress`, the install bound read-only at its own path, the project cache bound read-write, the
definition's variables and PATH), running every backticked command of the prompt block verbatim
(`out/e2e-<tool>.txt`). Every PNG was opened and looked at.

|                 | ffmpeg 9.0.2+2026-11-09-12-42                                                                                                                    | Blender 5.2.3                                                                                                                          | Inkscape 1.4.4                                                                                                                                                          |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| lookup          | found (GitHub API)                                                                                                                               | found (HEAD on `ftp.nluug.nl`)                                                                                                         | unverified, both runs: inkscape.org answered 502                                                                                                                        |
| install         | 3.3 s, 299,192,320 B on disk                                                                                                                     | 31 to 38 s, 1,255,354,368 B                                                                                                            | 50 to 71 s, 455,630,848 B                                                                                                                                               |
| served by       | github.com release                                                                                                                               | `ftp.nluug.nl` (first mirror)                                                                                                          | `inkscape.org` in the first run; in the others inkscape.org answered 502 and the mirror address `media.inkscape.org` served it, as the pin's recorded `url` shows       |
| prompt commands | transcode to H.264 + AAC (110 ms, `ffprobe` says `h264`, `aac`, 640x360), frame grab (36 ms, `out/ffmpeg-frame.png`), probe (19 ms), exit 0 each | `.blend` render (3.5 s, `out/blender-cycles-frame.png`), default cube, no `.blend` (3.6 s, `out/blender-cycles-cube.png`), exit 0 each | SVG to PNG (250 ms, `out/inkscape-text.png`: text in Liberation Sans bold, the Arial line and the monospace line with its check mark), SVG to PDF (236 ms), exit 0 each |

- **ffmpeg:** `-encoders` lists `libopenh264`, `libvpx-vp9`, `libsvtav1`, `libopus`, `libmp3lame` and
  no `libx264`; `bin/` holds `ffmpeg` and `ffprobe` only. The frame-grab command first read
  `-frames:v 1 frame.png` and printed an image2 warning about a missing sequence pattern with the
  file written anyway; `-update 1` is in the prompt now.
- **Blender:** EEVEE through llvmpipe worked in the sandbox on the built image, 36 to 39 s for the
  first render of a 640x360 scene (`out/blender-eevee.png`), and 7 s for the next with
  `MESA_SHADER_CACHE_DIR` in the project's cache (3.6 MB of `mesa_shader_cache_db`), which the
  definition now sets. `libegl1` alone is enough: it depends on `libegl-mesa0`, which came with it.
  A render to a bare file name (`-o cube_####`, and `./cube_####`) with no `.blend` open failed with
  `Couldn't create directory for file`; a path with a folder in it (`render/cube_####`) works and is
  what the prompt says.
- **Inkscape's fonts were the one thing the runs found that no fixture could.** The first install
  wrote `etc/fonts/fonts.conf` with `<dir prefix="relative">../../fonts/liberation</dir>`, the form
  Playwright's `fonts.conf` uses, and every call exited 0 with `Pango-CRITICAL ... PANGO_IS_FONT`
  on stderr and no text in the PNG (`out/inkscape-relative-fonts-no-text.png`). The AppImage's
  fontconfig (Ubuntu 20.04's 2.13) ignores `prefix="relative"` and read the path from its working
  directory. With the folder's absolute path (the install is always mounted at its own path) the
  same run draws the text. `fonts.conf` is written by the definition per version, with the path.
- **Inkscape's install:** the tree check refused nothing once `lib64/ld-linux-x86-64.so.2`,
  `usr/lib/python3.8/sitecustomize.py` and `etc/fonts/fonts.conf` were dropped; `bin/inkscape` is a
  relative link to `../AppRun`, and `inkscape --version` answers `Inkscape 1.4.4 (dcaf3e7, 2026-05-05)`
  through it. The gallery address's redirect to media.inkscape.org was followed in the run where
  inkscape.org answered, and a run where it answered 502 took the file from the mirror address.
- **Timing against a launch's wait:** Inkscape's 50 to 71 s is past `INSTALL_WAIT_MS` (60 s) on this
  host, almost all of it the 120 MB download, so a first turn can report it still installing.

ImageMagick (the battery in `.claude/spikes/media-tools/im-policy-proof.sh`), in the production
sandbox recipe on the built image with `docker/imagemagick-policy.xml`
(`out/im-policy-ours.txt`): 13 attacks BLOCKED-BY-POLICY with nothing written (and 5, http:, ftp:, url:, a `.mvg` file and an
`/etc` file read as an image, BLOCKED-NOT-POLICY: no coder, which they would hit with the policy deleted), `ephemeral:` leaving its
file in place, and the ordinary work running (gradient, resize, composite, annotate with
`-font DejaVu-Sans-Bold`, `label:`, PNG to JPEG and WebP, identify; `out/imagemagick-annotated.png`),
and a 20,000 px canvas refused by the width limit. The same battery on a throwaway container with
Debian's own `policy.xml` in place of ours (`out/im-policy-debian-default.txt`): three OPEN, the MSL
script writing its file, a pipe write (`|cat>pipe.png`), and the 20,000 px canvas; SVG, `text:` and
the rest were blocked there by accident (no `rsvg-convert`, no coder), not by policy. `-annotate`
with no `-font` fails (`unable to read font`) with either policy: ImageMagick has no default font in
this image, and DejaVu is installed because Debian's `imagemagick` depends on it.

Image size, `docker image inspect .Size`: 1,477,308,982 B for the Playwright branch's Dockerfile
(`ai-hub-media-before`), 1,540,781,711 B with the media layer (`ai-hub-media-wt`), +63,472,729 B in 50
packages (xz-utils, squashfs-tools, libgl1, libice6, libsm6, libegl1 with libegl-mesa0, and
Debian's imagemagick with its libraries and fonts-dejavu-core).

The throwaway runner (`e2e.ts`) and the spike's `sandbox-run.ts` and `check-trees.ts` are not kept:
they failed the sealed validate lane's type-aware lint (`git show c4144c8` has the last two). The
installs and the sandbox ran in the worktree's own compose service on its own volume, removed at the
end with the images.

## Spike files

All in `.claude/spikes/media-tools/`, none of them product code. Throwaway tags `ai-hub-spike-media:*`.

- Runners: `sandbox-run.ts` (removed; see section 8), `sb.sh` (the one-off container with the
  server's `security_opt`), `run-blender.sh`, `run-ink.sh`, `run-ink-apt.sh`, `run-im.sh`, `run-ffmpeg.sh`,
  `run-bun.sh`, `run-check-trees.sh`.
- Tasks run inside the sandbox: `blender-task.sh`, `blender-home-task.sh`, `ink-task.sh`, `im-task.sh`,
  `im-policy-task.sh`, `im-apt-task.sh`, `ffmpeg-task.sh`; `im-policy.xml` is our policy.
- Images: `Dockerfile.chrome` (the Chromium layer), `Dockerfile.extra` (one tool's packages), `build-extras.sh`, `sizes.sh`.
- Probes: `unpack-host.sh`, `xz-test.sh`, `im-extract.sh`, `ink-extract.sh`, `appimage-offset.py`,
  `check-trees.ts` (removed), `ldd-all.sh`, `apt-versions.sh`, `apt-sizes.sh`, `gl-deps.sh`, `deb-im-policy.sh`,
  `blender-probe.ts`, `jvs.sh`, `ink-fetch-*.sh`, `ink-download.sh`.
- Outputs: `*-run*.txt`, `ldd-*.txt`, `check-trees.txt`, `build-extras.txt`, `sizes.txt`, `apt-*.txt`,
  `xz-test.txt`, `blender-probe.txt`, and `samples/*.png`.

## Cleanup

Removed every `ai-hub-spike-media:*` image and all downloads and unpacked trees (about 5 GB in the session
scratchpad). The spike used only `docker run --rm`, so no containers, networks or volumes were left, and
the `media-tools-spike-bbe2cf67` compose project was never started. `ai-hub:latest` and the running stack were not touched.
