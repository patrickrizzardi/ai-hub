# Toolchains

<!-- cspell:words relatime noatime cgo cpython GOCACHE GOFLAGS GOPATH GOTOOLCHAIN libatomic libc modcacherw pycache rustc venv zstd chromium fontconfig libgbm libllvm mesa gallium liberationfonts dejavu libz BtbN ffprobe ffplay fribidi harfbuzz libaom libx shentsize shnum shoff Xvid libopenh EEVEE llvmpipe libegl libgl libice libsm squashfs unsquashfs AppRun AppImage appimage nluug dotsrc rwth freedif halifax magick MSVG MVG EPHEMERAL cdn sccache RUSTC clippy rustfmt llvm -->

Reader: an engineer building or changing the Toolchains feature (the sandbox's mounts and the
settings and project screens are built on what is here), and the one who maintains it later.

A toolchain is a program an agent runs that the image does not ship: Node, Python, Go and Rust
first, then Playwright, a browser kit, then ffmpeg, Blender and Inkscape. The hub downloads the
vendor's official release, checks it against the vendor's checksum (or a digest the definition pins
when the vendor publishes none we can use), unpacks it into a cache volume and keeps it there,
read-only, one folder per version. Unlike a service there is nothing to start or provision; a
toolchain is a sibling of Services, not a kind of service. A ninth toolchain is one definition file
and one registry line. Linux x86_64 with glibc is the only platform, since it is the hub's image's.

Evidence for the choices below is in `.claude/spikes/toolchains-findings.md` and, for Playwright
and the media toolchains, `.claude/spikes/screenshot-findings.md` and
`.claude/spikes/media-tools-findings.md`. Decided: `git log --grep=toolchains-installer`, and for
ffmpeg, Blender, Inkscape and the installer kinds they added, `git log --grep="ffmpeg, Blender"`.

## The image

The image carries what the toolchains need from the system and cannot bring themselves:
`libatomic1` (official Node does not start without `libatomic.so.1`), and `gcc` with `libc6-dev`,
the C linker and glibc's development files that a Rust build on the gnu target links with, as cgo,
node-gyp and Python C extensions. They add about 304 MB. The image's GNU tar unpacks the
`.tar.gz` archives, with the hub decompressing the gzip itself, and the `.tar.xz` ones (Blender's
and ffmpeg's) behind `xz -dc`, from `xz-utils`. A `.zip` the hub unpacks itself (`zip.ts`, below),
so the image has no `unzip`, and an AppImage (Inkscape's) is unpacked by `unsquashfs`, from
`squashfs-tools`, at the squashfs behind its ELF runtime (`appimage.ts`, below); together the two
packages add 4.1 MB.

Playwright's browser needs 17 more packages, 46 with what they depend on, installed in a second apt
layer of the Dockerfile with `--no-install-recommends` (about 314 MB: `libgbm1` depends on
`mesa-libgallium`, which brings `libllvm19`, 127 MB, and `libz3-4`, 27 MB). They are in the image and
not in the toolchain's folder because the dynamic loader finds them in the image: a launch may not
set `LD_LIBRARY_PATH` (the `LD_` names are the confinement's, `shared/validation/Secret.ts`
`isReservedEnvName`, which `definition.ts` `mayLaunchSet` applies), and `dpkg --force-depends` or
stubs leave apt reporting broken packages for every later layer. A sandbox that never picks
Playwright carries them unused.

A third apt layer carries what the media toolchains and ImageMagick need: `xz-utils` and
`squashfs-tools` (above); `libgl1`, `libice6` and `libsm6`, which Blender's binary links and the
Playwright layer lacks, and `libegl1` (it brings `libegl-mesa0`, Mesa's EGL driver), without which
EEVEE aborts with `Couldn't open libEGL.so.1` (Cycles needs neither); and Debian's `imagemagick`,
with its `policy.xml` replaced by the hub's (below). ffmpeg and Inkscape need no library from the
image. Blender's libraries share Mesa with the Playwright layer, so the whole layer adds 63.5 MB in
50 packages.

## The catalog

The catalog is code: a registry (`server/modules/toolchains/registry.ts`) of definitions, one file
per toolchain in `definitions/`, listed in the order the Settings page lists them: Node, Python,
Go, Rust, Playwright, ffmpeg, Blender, Inkscape. A definition (`definition.ts`) declares:

- its catalog key (lowercase; also its folder name in the cache), its label, and its vendor as the
  owner reads it;
- the origins the hub may reach for it, every redirect target included, as bare `https://` origins;
- the one canonical form of its versions, which is also the version's folder name;
- where a version is looked up and how to read the answer (below); a definition that installs only
  versions it pins itself also says which it carries (`carried`), and any other reads as not found
  without a request;
- the archives one version is made of, each with the digest it must have (the vendor's sha256, npm's
  sha512, or one the definition pins), its kind (`tar.gz`, `tar.xz`, `zip` or `appimage`), its
  listed length where there is one, other addresses (`mirrors`) that serve the same file, how many
  leading folders are stripped, the folder of the install it unpacks into, and, for an archive only
  part of which is the toolchain, the one folder to unpack and the paths to drop after (a Rust
  component's `manifest.in`; ffmpeg's `bin/ffplay`; Inkscape's two absolute symlinks and its own
  `fonts.conf`);
- optionally, files the hub writes into the install from the definition's own text, before any
  archive (Playwright's launcher and `fonts.conf`; Inkscape's `fonts.conf`), and program aliases,
  symlinks it makes there the same way (Inkscape's `bin/inkscape` to `AppRun`);
- the install's folders that go on PATH, and the variables a launch sets, as a pure function of the
  install's path and a cache folder the launch provides for that toolchain alone, with the bin
  folders in that cache that go on PATH;
- its main programs, which get a versioned name when a project picks more than one version (below),
  and what the agent is told: what its cache holds (none, for a toolchain that keeps nothing
  there), and anything else about running it.

The registry checks each definition as it is listed, so a malformed one fails the hub's start: a
name in the catalog's grammar, at least one origin and every one a bare HTTPS origin (scheme, host,
optional port, nothing else), bin folders, main programs, files and program aliases inside the
install (`definition.ts` `staysInside`; an archive's `into` and `drop` are known only once a release
is read, so the installer checks them with the same function before it downloads), and a launch
environment that sets no variable the hub's confinement owns, none another definition sets, and only
absolute PATH folders. HTTPS is enforced there, once; the fetch follows a definition's origins
exactly. The variables a definition may not set are the ones a project secret may not
(`shared/validation/Secret.ts` `isReservedEnvName`: `HOME`, `TMPDIR`, `PATH`, the proxy variables,
the loader's, the CLI's), since a launch's variables reach bwrap and the CLI as well as the agent's
commands, with one exception: `NODE_USE_ENV_PROXY`, which loads no code. The environment is checked
by calling it once with stand-in paths, and a launch drops any such variable again whatever paths it
is called with.

| toolchain  | vendor                                                                                 | version form                                                  | origins                                                                                                                                         | archives and checksums                                                                                                                                                      |
| ---------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node.js    | nodejs.org                                                                             | `26.13.0`                                                     | nodejs.org                                                                                                                                      | `node-v<version>-linux-x64.tar.gz`, its line in the release's `SHASUMS256.txt`                                                                                              |
| Python     | python-build-standalone, Astral's relocatable CPython builds on GitHub, not python.org | `3.13.18+20261026`: the CPython version and the release tag   | api.github.com, github.com, release-assets.githubusercontent.com                                                                                | `cpython-<python>+<tag>-x86_64-unknown-linux-gnu-install_only.tar.gz`, its line in the release's `SHA256SUMS`                                                               |
| Go         | go.dev                                                                                 | `1.27.3` (also `1.20`, `1.28rc1`), without `go`               | go.dev, dl.google.com                                                                                                                           | `go<version>.linux-amd64.tar.gz`, its sha256 and length in go.dev's every-release JSON                                                                                      |
| Rust       | static.rust-lang.org                                                                   | `1.99.1`, a numbered stable release                           | static.rust-lang.org, github.com, release-assets.githubusercontent.com                                                                          | five components, `rustc`, `cargo`, `rust-std`, `clippy` and `rustfmt` for `x86_64-unknown-linux-gnu`, each with its `.sha256` beside it, and sccache's musl release (below) |
| Playwright | npm, Chrome for Testing and the fonts' GitHub releases                                 | `1.65.0`, a playwright-core version the hub has a row for     | registry.npmjs.org, cdn.playwright.dev, storage.googleapis.com, github.com, objects.githubusercontent.com, release-assets.githubusercontent.com | four archives, one kit (below): npm's sha512, and sha256s the definition pins                                                                                               |
| ffmpeg     | BtbN's FFmpeg-Builds on GitHub                                                         | `9.0.2+2026-11-09-12-42`: ffmpeg's version and the build hour | api.github.com, github.com, release-assets.githubusercontent.com                                                                                | `ffmpeg-n<version>-<n>-g<hash>-linux64-lgpl-<series>.tar.xz`, its line in the release's `checksums.sha256`                                                                  |
| Blender    | blender.org, from four of its download mirrors                                         | `5.2.3`, a version the hub has a row for                      | ftp.nluug.nl, mirrors.dotsrc.org, ftp.halifax.rwth-aachen.de, mirror.freedif.org                                                                | `blender-<version>-linux-x64.tar.xz`, its sha256 pinned in the row                                                                                                          |
| Inkscape   | inkscape.org                                                                           | `1.4.4`, a version the hub has a row for                      | inkscape.org, media.inkscape.org, github.com, objects.githubusercontent.com, release-assets.githubusercontent.com                               | the AppImage, its sha256 pinned in the row, and the fonts of Playwright's kit                                                                                               |

Every checksum but Playwright's browser and fonts, Blender's and Inkscape's comes from the vendor's
own host (Go's from go.dev, for an archive on dl.google.com), so it proves the download is what the
vendor serves, not who made it. Node's and Rust's OpenPGP signatures are not checked;
python-build-standalone and BtbN publish none. Blender's and Inkscape's are pinned in the
definition (below), so they prove the download is the file that was compared when the row was
added.

What a launch gets from each, from the findings' measured runs:

- **Node.js:** `bin` on PATH; `npm_config_cache` and `npm_config_prefix` in the cache, with the
  prefix's `bin` on PATH (the install is read-only, so `npm install -g` writes there);
  `NODE_USE_ENV_PROXY=1`, without which Node's own `fetch` has no DNS in the sandbox. This is the
  real Node, ahead of the image's Bun-backed `node` shim on PATH. Main program: `node`.
- **Python:** `bin` on PATH; `PIP_CACHE_DIR` in the cache. Packages go into a venv in the project.
  Main program: `python3`, python-build-standalone's own name for the interpreter.
- **Go:** `bin` on PATH; `GOPATH` and `GOCACHE` in the cache, with `GOPATH/bin` on PATH;
  `GOFLAGS=-modcacherw`, since Go makes its module cache read-only and a read-only folder in a
  launch's scratch or a worktree cannot be deleted; `GOTOOLCHAIN=local`, so a `go.mod` asking for a
  newer Go does not make Go download one. Main program: `go`.
- **Rust:** `bin` on PATH; `CARGO_HOME` in the cache, with its `bin` on PATH. `target/` is the
  project's. Main programs: `rustc` and `cargo`; `clippy` (`cargo clippy`, `clippy-driver`) and `rustfmt` (`cargo fmt`, `rustfmt`) come with the install as components. `LLVM_SYS_181_PREFIX=/usr/lib/llvm-18`, the image's
  LLVM 18 (the Dockerfile's `llvm-18-dev` layer), for crates built on `llvm-sys` 181. Also `RUSTC_WRAPPER`, the install's `bin/sccache`,
  and `SCCACHE_DIR`, `<cache>/sccache`: in a writable launch the project's cache, so one compiler
  cache serves every worktree and session of the project and outlives each worktree; off for a
  project that does not pick Rust. sccache is carried inside the Rust definition as a sixth archive
  (a pinned release of github.com/mozilla/sccache, its `.sha256` a bare digest), not as a toolchain
  of its own: it needs no pick or Settings row and cannot be on without Rust. A Rust install made
  before it was carried has no `bin/sccache`, and one made before clippy and rustfmt were carried
  has no `bin/cargo-clippy`, `bin/clippy-driver`, `bin/rustfmt` or `bin/cargo-fmt`: the installer
  adds the missing archives to it in place at its next launch (the definition's `requires`,
  "Installing" below), so it gains them with no step of the owner's; its launch sets neither sccache
  variable until sccache is there. Each sandbox has its own network
  namespace, so each session runs its own sccache server; they share the disk cache safely (an entry
  is written to a temporary file and renamed, and a server that evicts only makes another's read a
  miss; 8 concurrent builds on a 5 MB cap gave no cache error). `CARGO_INCREMENTAL` is left alone:
  sccache skips the crates cargo compiles incrementally and caches the registry crates either way.
  No size cap is set; sccache's default is 10 GiB per project. Decided and measured: `git log
--grep=sccache`.
- **Playwright:** `bin` on PATH, holding `playwright`; `PLAYWRIGHT_BROWSERS_PATH` and
  `FONTCONFIG_FILE` pointing into the newest install, and `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`, since
  the install is read-only. It keeps nothing in its cache. Main program: `playwright`.
- **ffmpeg:** `bin` on PATH, holding `ffmpeg` and `ffprobe`. No variables, nothing in its cache.
  Main programs: `ffmpeg` and `ffprobe`.
- **Blender:** the install's root on PATH, where `blender` is. `MESA_SHADER_CACHE_DIR` in the cache,
  which holds Mesa's compiled-shader cache (EEVEE's). Main program: `blender`.
- **Inkscape:** `bin` on PATH, holding `inkscape`, a link to the install's `AppRun`. No variables
  (`AppRun` sets its own), nothing in its cache. Main program: `inkscape`.

## Playwright

Playwright is the project's browser automation: end-to-end tests and screenshots alike. A project
that picks it gets the whole kit, as one install of one version, never a part of it:

```
/toolchains/playwright/<version>/
  core/                                     playwright-core (the CLI cli.js, and the library)
  browsers/chromium_headless_shell-<rev>/
    chrome-headless-shell-linux64/          the browser, in the layout Playwright looks for
  browsers/ffmpeg-<rev>/ffmpeg-linux        Playwright's own ffmpeg, which records page video
  fonts/liberation/  fonts/dejavu/          Liberation 2.1.5 and DejaVu Sans 2.37
  fonts/fonts.conf                          what FONTCONFIG_FILE points at
  bin/playwright                            the launcher
```

A version is a playwright-core version. It is installable when `RELEASES` in
`definitions/playwright.ts` has a row for it, which is also the whole list the catalog offers: a
version npm has and no row names looks up as not found, and one that reaches an install is
refused (`versionNotFound`).

- **playwright-core** comes from the npm registry and is checked against the sha512 `dist.integrity`
  the registry lists for the version, read when the install starts; a missing one, or one that is not
  a sha512, refuses the install before anything is downloaded.
- **chromium-headless-shell** is the zip Chrome for Testing publishes, downloaded through Playwright's
  own address, `cdn.playwright.dev/builds/cft/<browserVersion>/linux64/…`, which redirects to Chrome
  for Testing's bucket. Google publishes no sha256 for it (an md5 and a CRC-32 only), so the row pins
  the sha256 and length of the zip as computed from the download: integrity on the first download,
  as the Dockerfile's OpenVSCode server is. The `chromium` and `revision` fields come from the
  core's `browsers.json` (`chromium-headless-shell`'s `browserVersion` and `revision`).
- **ffmpeg** is the build Playwright pins (`ffmpeg`'s `revision` in the core's `browsers.json`), a
  2.2 MiB static LGPL binary from `cdn.playwright.dev/builds/ffmpeg/<revision>/ffmpeg-linux.zip`.
  Playwright never reads ffmpeg from PATH, so the hub's browser driver can record video only with
  this one in the kit. The row pins its sha256 and length like the browser's. A kit installed before
  it is completed at its next install request (`requires`, which names the file only while every
  row pins one revision).
- **The fonts** are Liberation Sans, Serif and Mono and DejaVu Sans, from their projects' GitHub
  releases, with a sha256 and length pinned in `FONTS` (`definitions/fonts.ts`, shared with
  Inkscape). The image has no fonts of its own, and with none Chromium draws generic families as
  blanks. `fonts.conf` finds them relative to itself, aliases sans-serif, serif and monospace to
  them, and keeps Chromium's font cache in `/tmp`. No emoji and no CJK.
- **The launcher**, `bin/playwright`, runs the CLI under the image's Bun with the browser and fonts
  of its own folder, so `playwright-<version>` runs its own version's browser when a project picks
  several. `playwright` is playwright-core's CLI (`screenshot`, `pdf`, `open`); it has no `test`
  command.
- **The test runner** `@playwright/test` is not in the kit. The agent installs the same version into
  its project (`bun add -d @playwright/test@<version>`, which works through the egress proxy) and runs
  `bun node_modules/@playwright/test/cli.js test`; it finds the kit's browser by itself. A
  script can also import the kit's library by path, with nothing installed. Both ran in a sandbox
  of the production recipe, against a file and against a dev server the agent started on
  `127.0.0.1` (`.claude/spikes/screenshot-findings.md`).

Chromium's own sandbox cannot start inside the agent's (the user namespace it needs is disabled), so
Playwright runs it with `--no-sandbox`, which it passes by default. The browser then has the rights of
the agent's own shell in the same sandbox, and no more.

**Adding a version.** Download the new core's tarball and read `browsers.json` in it for
`chromium-headless-shell`'s `browserVersion` and `revision`. Download
`https://cdn.playwright.dev/builds/cft/<browserVersion>/linux64/chrome-headless-shell-linux64.zip`
and take its sha256 and length; do the same for `https://cdn.playwright.dev/builds/ffmpeg/<revision>/ffmpeg-linux.zip` (`ffmpeg`'s `revision` in `browsers.json`). Add a row to `RELEASES`. Check that the zip's top folder is still
`chrome-headless-shell-linux64`, that `ldd` on `chrome-headless-shell` reports no library the image
lacks (if it does, the Dockerfile's apt layer gets the package), and install it through the hub once.

## ffmpeg

BtbN's FFmpeg-Builds, the static builds ffmpeg.org's download page points at (ffmpeg.org publishes no
binaries): `ffmpeg` and `ffprobe` in `bin/`, nothing else of use in a sandbox (`ffplay`, a third of
the folder, is dropped). The catalog takes the **LGPL** build of each numbered series
(`ffmpeg-n9.0.2-48-gd4070a14ce-linux64-lgpl-9.0.tar.xz`), which has no libx264, libx265 or Xvid
(GPL) and encodes H.264 through OpenH264, VP8/VP9, AV1 (libaom, SVT-AV1), AAC, Opus and MP3. It
links nothing from the image. 136 MB to download, 299 MB on disk.

A version is the ffmpeg version and the hour BtbN built it, joined by `+`: `9.0.2+2026-11-09-12-42`
(tag `autobuild-2026-11-09-12-42`). The ffmpeg part has two or three numbers (`10.0`, a series' first
release, or `9.0.2`). It is looked up and installed from GitHub's API, the release of its tag, which
lists every series that hour built: the install reads the release once for the file's exact name and
length, and the checksum from the release's `checksums.sha256`, so it proves the file is what BtbN
published, not who made it. GitHub keeps only the newest releases, so an older tag can be gone from
the vendor while its install stays in the cache. The repository lives at
`FFmpeg-Builds/FFmpeg-Builds` (`BtbN/FFmpeg-Builds` redirects to it).

**Adding a version.** Nothing to write: any `<ffmpeg version>+<hour>` a release lists installs. Add it
in Settings, with the number and hour from `https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases`
(the lookup says `notFound` for a number the hour's release has no LGPL build of, a GPL-only series
included). A new numbered series is picked up with no change; a build with another layout needs the
definition read again.

## Blender

The official Linux x64 release (`blender-5.2.3-linux-x64.tar.xz`), run headless in a sandbox:
`blender -b`, Cycles on the CPU, EEVEE through Mesa's software OpenGL, no GPU, no network. 385 MB to
download, 1.26 GB on disk. EEVEE compiles its shaders on the first render of a scene (36 to 39 s for
a small one, against 7 s with Mesa's shader cache kept), so the definition sets
`MESA_SHADER_CACHE_DIR` into the project's cache for this toolchain, which is the only thing its
cache holds. Its libraries are the image's third apt layer (`libgl1`, `libice6`, `libsm6`, and
`libegl1` for EEVEE).

download.blender.org, Blender's own host, answers the hub's `fetch` with a Cloudflare challenge
(403, `cf-mitigated: challenge`), the archive, its `.sha256` and the folder listing alike. The
definition therefore downloads from four mirrors blender.org lists (`ftp.nluug.nl`,
`mirrors.dotsrc.org`, `ftp.halifax.rwth-aachen.de`, `mirror.freedif.org`), in that order, the first
that answers 200 serving the file. A mirror is a volunteer's host, not the vendor, so the archive's
sha256 is **pinned in `RELEASES` per version**, never read from a mirror at install time: the digest
is what decides whether a mirror served Blender's file, and a mirror serving other bytes is a
`checksumMismatch`, not a reason to try the next.

**Adding a version.** For each of the four mirrors, download
`<mirror>/Blender<major.minor>/blender-<version>.sha256` and take its
`blender-<version>-linux-x64.tar.xz` line; the four must agree, and each mirror's `Content-Length`
for the archive must be the same. Add a row to `RELEASES` with the sha256 and the length, say in the
commit which mirrors were compared, check `ldd` on the new `blender` for a library the image lacks,
and install it through the hub once. A version with no row looks up as not found without a request,
and one that reaches an install is refused (`versionNotFound`).

## Inkscape

The official Linux AppImage (type 2: an ELF runtime with a squashfs behind it), unpacked and never
run. `--appimage-extract` would execute the vendor's runtime on the hub, outside any sandbox, on a
file the hub has just downloaded, with the checksum the only thing between a changed download and
code running as the hub's user. So `appimage.ts` reads the squashfs's offset out of the ELF header
(`e_shoff + e_shentsize * e_shnum`), checks the squashfs magic there, adds up the file sizes
`unsquashfs -ll` lists against the unpack cap, and unpacks with `unsquashfs -o <offset>`, which
executes nothing in the image. 120 MB to download, 456 MB on disk. The install takes about a minute,
almost all of it the download, which is past the 60 seconds a launch waits for installs
(`INSTALL_WAIT_MS`): a project's first turn after picking it can be told that Inkscape is still
installing, and it is there from the next turn.

```
/toolchains/inkscape/<version>/
  AppRun  usr/  lib/  lib64/        the AppImage's tree, as it unpacks
  etc/fonts/fonts.conf              ours, in place of the AppImage's (below)
  fonts/liberation/  fonts/dejavu/  the same pinned fonts as Playwright's
  bin/inkscape                      a link to ../AppRun: the program alias
```

What the install does that a plain unpack does not:

- **Three paths are dropped.** `lib64/ld-linux-x86-64.so.2` and `usr/lib/python3.8/sitecustomize.py`
  are symlinks the builder left to its own `/lib` and `/etc`, dangling on any other machine and used
  by nothing (`AppRun` starts the bundled loader itself). The tree check refuses an absolute symlink,
  except one the definition names in `drop`, which is deleted before anything reads it; any other
  absolute symlink in the AppImage still refuses the install, naming it. The third path is the
  AppImage's `etc/fonts/fonts.conf`.
- **Fonts are ours.** Without fonts Inkscape draws text as nothing and exits 0, and the image has none
  its fontconfig would read. `AppRun` sets `FONTCONFIG_FILE` to `etc/fonts/fonts.conf` of its own
  folder on every run, so no variable can point at ours; the file at that path is ours instead, with the
  pinned Liberation and DejaVu fonts' folders in it by absolute path. Not relative: the AppImage's
  fontconfig (Ubuntu 20.04's 2.13) ignores `prefix="relative"` and reads the path from its working
  directory, which finds no font and draws no text. The installer passes the install's own path to
  the definition's `files`, and an install is always mounted at its own path, so it holds in the
  sandbox.
- **`inkscape` is an alias.** `AppRun` runs the program named by the name it was started as
  (`usr/bin/<name>`, else `usr/bin/inkscape`), so the definition's `aliases` make `bin/inkscape`, a
  relative link to `AppRun`; the versioned names (`inkscape-1.4.4`) fall back to `usr/bin/inkscape`.
- **Hard links are allowed here, and only here.** The squashfs holds 35 files with a second name, mostly
  under `usr/lib/python3.9/distutils`, and `unsquashfs` makes them as hard links. For an `appimage`
  archive `checkTree` allows a file with several names when every one of them is a name the walk
  found inside the tree (`nlink` equals the names seen), so a file with a name anywhere else is still
  refused, and a `.tar.gz`, `.tar.xz` or `.zip` with any hard link is refused as before. The freeze
  and the disk total count such a file once.
- **A setuid bit never arrives.** `unsquashfs`, run as the hub's user, cannot chown and drops it; run
  as root it would keep it, and the tree check refuses it.
- **A full volume is `noDiskSpace`,** as for tar, and `unsquashfs`'s own words, which name the
  staging folder, are shown with it replaced by `<staging>`.

inkscape.org publishes the checksum only as free text in an HTML page (`sha256sum: ...`, `sha256: ...`
on older ones), which the hub does not scrape, so a row pins the AppImage's sha256 and length. The
address is the permanent gallery item, `inkscape.org/gallery/item/<id>/Inkscape-<version>.AppImage`,
which redirects to `media.inkscape.org`; the file at
`media.inkscape.org/dl/resources/file/Inkscape-<version>.AppImage` is its mirror, tried when
inkscape.org answers anything but 200 (it answers 502 at times; the name is reused for the newest
release only, so older versions have the gallery address alone). The lookup is a HEAD of the gallery
address, which reads `unverified` while inkscape.org is down.

**Adding a version.** Find the release on
`https://inkscape.org/release/inkscape-<version>/gnulinux/appimage/dl/`, which links the gallery
item. Download the AppImage and take its sha256 and length; compare the sha256 with the one the page
prints. Add a row to `RELEASES` with the gallery path, the media path where the file is there, the
sha256 and the length. Install it through the hub once and render text (the prompt's SVG to PNG
command on an SVG with text): an AppImage that adds another absolute symlink is refused naming it, to
be added to `DROPPED` with a reason, and a fontconfig that now reads relative paths is a reason to
read `fonts.ts` again. A version with no row looks up as not found without a request.

## ImageMagick

Not a toolchain: Debian's own `imagemagick` (7.1.1-43, `+deb13u14`), installed in the image's third
apt layer with `--no-install-recommends`, like git and curl. It is on every agent's PATH as `magick`,
with no pick and no install, and the Settings page lists it under "Built into the image", with the
version the hub read from `magick --version` (as for Bun, git and curl, in `GET /toolchains`'s
`imageTools`, `server/modules/toolchains/imageTools.ts`: read once after the hub starts; a tool whose
version cannot be read has a null `version` and an `error`). Updates are Debian's security updates,
through the image's rebuilds. `fonts-dejavu-core` comes with it, so `-font
DejaVu-Sans` works; a bare `-annotate` with no `-font` fails with `unable to read font`.

The image ships its own `policy.xml` (`docker/imagemagick-policy.xml`, copied over
`/etc/ImageMagick-7/policy.xml`), because the packaged one is not enough: it blocks `@file` and URLs
but runs an MSL script and a pipe write and has no size limit. Ours refuses every coder, then allows
the raster formats (PNG, JPEG, GIF, WebP, TIFF, BMP, ICO, PNM, HEIC, AVIF) and the `xc:`,
`gradient:`, `canvas:`, `plasma:`, `pattern:`, `label:` and `caption:` generators, then refuses MSL,
MVG, MSVG, SVG, URL, HTTP, HTTPS, FTP, TEXT, EPHEMERAL and a few more by name again, after the allowed
list, since ImageMagick applies the last policy that matches. It also refuses delegates and filters,
the `@file`, stdin, pipe and `/etc`, `/proc`, `/sys` paths, and limits time (120 s), memory (1 GiB),
map (2 GiB), disk (2 GiB), area (64 MP), width and height (16 KP). An agent that needs SVG uses
Inkscape.

Two checks hold it. The image build runs `docker/imagemagick-policy-check.sh`, which fails the build
unless four attacks are blocked (msl:, a pipe write and a 20,000 px canvas, which the packaged policy
lets through, and label:@file), so an image without the policy, or with a widened one, is never built.
The wider battery, `docker/imagemagick-policy-proof.sh`, is run by hand in a sandbox on a
rebuilt image: each attack row says whether the policy blocked it (13 rows) or it was blocked only
because this build has no such coder (http:, ftp:, url:, a `.mvg` file, an `/etc` file read as an
image: 5 rows, which prove nothing about the policy), and the ordinary work (resize, composite,
annotate, label, format conversion, identify) must still work. Its output with ours and with the
packaged policy is in `.claude/spikes/media-tools/out/`. Decided, with the evidence:
`git log -i --grep=imagemagick`.

## Versions and the lookup

A version the owner adds is looked up at its vendor before it is saved
(`server/modules/toolchains/versions.ts`, `versionChecker()`), from the hub's container, within 5
seconds:

- **Go:** go.dev's every-release JSON (`/dl/?mode=json&include=all`, 2.26 MB); a version is found
  when its entry has a linux-amd64 archive.
- **Node.js:** `nodejs.org/dist/index.json`; found when the release's `files` has `linux-x64`.
- **Rust:** a HEAD of `channel-rust-<version>.toml`: 200 is found, 404 is not.
- **Python:** GitHub's API, the release of the version's tag
  (`/repos/astral-sh/python-build-standalone/releases/tags/<tag>`, 1.78 MB with 991 assets); found
  when the release has the version's linux x86_64 `install_only` archive. A tag GitHub does not
  have (404) is not found. Unauthenticated, the API allows 60 calls an hour from the hub's address.
- **Playwright:** npm's `playwright-core/<version>` document; found when it names a version the
  definition has a row for, so one the registry has and no row names is not found.
- **ffmpeg:** GitHub's API, the release of the version's tag
  (`/repos/FFmpeg-Builds/FFmpeg-Builds/releases/tags/autobuild-<hour>`); found when it lists an LGPL
  linux64 static build of the version's ffmpeg number. A tag GitHub does not have (404) is not found.
  The same 60 calls an hour.
- **Blender and Inkscape:** a version the definition has a row for (`VersionSource.carried`) is
  asked of its vendor with a HEAD (the archive on the first Blender mirror, the gallery address on
  inkscape.org): 200 is found. Any other version is not found without a request, since the vendor
  may well list it and the install would refuse it.

The answer is `found`, `notFound` (the vendor answered and does not list it), or `unverified`: no
answer within the deadline, a 403 or a 429 (how GitHub says the hour's calls are spent), a 5xx, a
redirect to a host the definition does not list, or an answer that is not JSON or is over 8 MB.
An unverified version is still saved, and its install says whether it exists. The hosts are the
definition's and a redirect is followed only within them. A found version is kept 10 minutes;
an address's whole answer is kept 1 minute, and every version it lists is answered from it
meanwhile, so a version released within the minute shows once it passes, and one call answers
every Go or Node version, or every CPython version of one Python release tag. `unverified` is never
kept. Lookups of one address while one is under way share it.

The Add version dialog asks the same lookup before anything is saved, through `POST
/toolchains/:toolchain/check-version` (`{ version }`, a body so the version is not in a URL), and
the add looks the version up again when it is pressed. The check refuses what an add refuses before
its lookup (`versionInvalid`, `versionAlreadyAllowed`, `tooManyVersions`, with the same statuses),
then answers `{ status, vendor }` with `status` one of the three above and `vendor` the vendor the
version was looked up on. It saves nothing, changes no row and pushes nothing; its answers come from
the same cache, so a dialog that checks as the owner types costs the vendor no more calls.

## Installing

`server/modules/toolchains/install.ts` installs one version, and nothing the hub installs ever runs
outside the sandbox: run unconfined, a toolchain writes into the cache (Python's `__pycache__`), so
the hub executes no downloaded file, a version probe included. An install, in order:

1. The definition names the version's archives and the digest each must have, read from the
   vendor (`vendor.ts`: GET only, the definition's origins only, bodies capped at 8 MB, 30
   seconds) or pinned by the definition. A vendor that publishes no checksum for an archive, or one
   of the wrong length for its kind (64 hex digits for sha256, 128 for sha512), refuses the install
   before anything is downloaded.
2. A fresh staging folder under `/toolchains/.staging/`, on the same volume as the installs, and in
   its tree the files and program aliases the definition makes itself, if it has any. Every path a
   definition names (an archive's `into` and `drop`, a file, an alias and its target) must stay
   inside the install, checked with the same function (`definition.ts` `staysInside`): the registry
   checks the files and aliases at the hub's start, and the installer the archives' paths before it
   downloads anything.
3. Each archive is streamed to a file there while it is hashed, from its `url` or, when that does not
   answer 200 (or at all), the first of its `mirrors` that does (Blender's four; Inkscape's
   `media.inkscape.org`). A failure after an answer has started is not retried on another address,
   and the pin records the address that served the file. Nothing reads it as an archive
   until its digest matches, its length is the listed length (Go's, ffmpeg's release listing and the
   pins of Playwright, Blender and Inkscape list one),
   and it is as long as its own Content-Length said. A download is cut off past 1 GiB, or past the
   listed length, and has 10 minutes.
4. A `.tar.gz` is unpacked by the image's tar and a `.tar.xz` by the same tar behind `xz -dc`, a
   `.zip` by the hub (below) and an AppImage by `unsquashfs` at its squashfs (Inkscape, above), into the archive's own
   fresh, empty folder in staging (inside it, the folder the archive is `into`), with
   `--no-same-owner`, `--same-permissions` (the archive's modes are kept, so the check below sees a
   setuid, setgid or world-writable bit the archive asked for; without it tar strips them
   silently), `--keep-old-files` (a duplicate member fails the install instead of replacing a file)
   and `--delay-directory-restore`. The hub decompresses a gzip itself, or reads `xz -dc`'s output
   (`--memlimit-decompress=512MiB`), and feeds tar through a count: an unpack that runs past 2
   minutes, or past 10 times the archive's download (64 MiB at the least; the real toolchains unpack
   to 3 to 3.6 times), is stopped, tar and xz killed, and the install refused. An xz stream that is
   damaged or cut off is refused by xz's exit code, since tar may call a short archive clean. An
   AppImage's listing is summed against the same cap before `unsquashfs` writes a byte, and its
   run has the same 2 minutes (`unpack.ts`).
   Within one run, tar refuses a member that climbs out with `..`, a hard link to a file outside,
   and a write through a symlink that same run made; any non-zero exit refuses the install. tar
   does not guard a symlink an earlier run left, which is why no archive is ever unpacked where
   another has been. A Rust component unpacks only its component folder, so its `install.sh` never
   lands.

   The zip reader (`server/modules/toolchains/zip.ts`) reads the central directory and checks
   every entry before it writes a byte: no zip64, no encryption, no method but stored or deflate; a
   name that is absolute or has a `..`, `.` or empty folder is refused, and so is one that two
   entries share; an entry made on Unix that is a symlink or anything but a file or a folder is
   refused; and the sizes the headers declare may not add up to more than the cap tar's unpack has.
   Each file is then inflated into a file that did not exist, and a file longer or shorter than its
   header says, or with another CRC-32, refuses the install, as does a run past 2 minutes. It
   keeps a file's mode and the tree check below refuses a setuid, setgid or world-writable one.

5. That folder is walked on its own (`tree.ts`) and the install is refused for anything that is
   not a file, a folder or a symlink (a fifo, a socket, a device); a setuid, setgid or
   world-writable mode; a file with more than one name (a hard link); a folder the hub cannot
   read; or a symlink that is absolute, loops, or leads outside the folder when followed as the
   kernel follows it, through every symlink on the way. A symlink inside it to something it does
   not hold is allowed. Two exceptions, both from the definition and the kind: an `appimage` tree may
   hold a file with several names when all of them are inside it, and a symlink the archive's `drop`
   names is not judged (it is deleted next). Then the archive's `drop` paths (a Rust component's
   `manifest.in`, which every component has; ffmpeg's `bin/ffplay`; Inkscape's three) are dropped,
   and the folder is merged into the install's tree: a folder both hold is merged, and
   any other path an earlier archive (or a file the definition wrote) already brought refuses the
   install, so nothing is ever
   written through a symlink. Once every archive is in, the whole tree is walked again by the same
   rules (a symlink that led nowhere in its own archive can lead out beside another), and
   everything below its root is made read-only.
6. The pin, `.install.json`, is written into the tree (below). An archive that brings its own
   `.install.json` is refused.
7. One rename moves the tree to `/toolchains/<name>/<version>`, and the root is made read-only.

Any refusal or failure deletes the staging folder, so an install that did not finish leaves nothing
at its path and nothing in staging. Each refusal has its code (`server/modules/toolchains/errors.ts`):
a digest other than the one expected is `checksumMismatch`; no checksum published, or a length other than
the vendor lists or the download declared, is `unverifiable`; a full volume, wherever the write that
found it was (the download, tar, the pin), is `noDiskSpace`. A crash midway leaves only a staging folder:
`sweepToolchainStaging()` deletes everything in `/toolchains/.staging/`, read-only folders
included. The hub runs it at its start (`server/main.ts`), before the app takes a request that could
start an install; a sweep that fails is logged and the hub starts anyway, since every install stages
in a fresh folder of its own.

One install or removal of a version runs at a time in the hub's process: two callers asking for one
version share its download, and a removal waits for an install under way. An install of a version
already in place downloads nothing, unless the definition's `requires` names a file the install
lacks (Rust's `bin/sccache`, `bin/cargo-clippy`, `bin/clippy-driver`, `bin/rustfmt` and `bin/cargo-fmt`, in an install made before they were carried): the release's archives
that the pin does not list, by digest, are then downloaded, checked and unpacked as above, merged
into the install in place, and the pin rewritten with them (`installedAt` kept). The install is
writable only meanwhile, and a running session keeps every file it had. If that fails (the vendor is
down, a digest does not match), the failure is logged, the install is answered as it was, and the
next launch tries again, so a working toolchain is never lost to it. A second process installing the same version at once loses the
rename and takes the winner's install.

Removing a version moves its folder into staging, then deletes it, so it is gone from its path at
once and another version's folder is never touched. What was built against it breaks: a venv links
its interpreter to the absolute path.

The pin records, for each archive, the address it was downloaded from (before any redirect), the
digest it matched with the algorithm (sha256 or sha512) and its length (a pin written before sha512
archives existed, with `sha256` in place of the two, reads the same), with the toolchain's name, the version, when it was installed,
and the unpacked tree's size on disk (`diskBytes`: every entry's blocks, as `du` counts them,
measured by the walk in step 5), which the settings page sums without walking the cache. A folder at
an install's path with no pin naming that toolchain and version is not taken for an install; it is
refused until it is removed.

## Settings, picks and install state

Settings › Toolchains is global (`server/modules/toolchains/settings.ts`, migration 80). Each
catalog toolchain has a switch, off until the owner turns it on, and a list of the versions the owner
allows, empty until the owner adds one: there is no default version. A toolchain that is off keeps
its list, and its installs, for when it is turned on again. A version is added in its toolchain's
canonical form (above) and looked up at its vendor first:

- the vendor lists it: saved, `verified`;
- the vendor answers that it has no such version: refused with `versionNotFound`, nothing saved;
- the vendor could not be asked: saved unverified, and its first install says whether it exists
  (`versionNotFound` when the vendor has no such release); one that installs is marked verified.

The answer names the vendor it was looked up on. A list holds at most 20 versions
(`tooManyVersions`), each once (`versionAlreadyAllowed`). In the database a stored version is held
to the cache's path-segment form, so none can become a path outside its folder.

A project picks versions from the allowed lists, several versions of one toolchain at once, and the
whole list is saved on each change. Picks are stored per (project, toolchain, version), each pointing
at its allowed version, so the database refuses a pick of a version that is not allowed. A pick must
be of a toolchain that is on (`toolchainDisabled`) and a version on its list (`versionNotAllowed`).
Deleting a project deletes its picks and its caches (below); its installs stay.

The removal rules, each refused with the projects named:

- a toolchain's switch cannot go off while any project picks one of its versions (`toolchainInUse`);
- a version cannot leave the list while any project picks it (`versionInUse`).

Both are judged under a share lock on the picks, so a pick saved at the same moment is either seen
by the refusal or waits for the change and is then refused itself.

Install state is per version (`server/modules/toolchains/state.ts`):

- `notInstalled`: nothing at its path;
- `installing`: an install this hub process has under way;
- `installed`: in the cache, with its size on disk and when it was installed, from its pin;
- `failed`: the last install's failure, with a stable code (`checksumMismatch`, `unverifiable`,
  `versionNotFound`, `hostRefused`, `vendorFailed`, `archiveRefused`, `noDiskSpace`, or
  `installFailed` for anything else, whose details go to the hub's log) and a plain message, and
  when it failed. It is kept in the hub's memory until the install is retried, the version leaves
  the allowed list or the hub restarts.
  A folder at the path that the hub did not install also reads failed (`notHubInstall`) until its
  files are removed.

The volume is the truth for installed: the state is read from the version's pin on every look, so it
holds whoever installed the version and across restarts, and an install's own size is summed into
the toolchain's and the hub's disk totals without walking the cache. A version that leaves the list
keeps its files; its row stays on the page (not allowed, still installed, still counted) until its
files are removed.

Every toolchain row carries `installRevision`, a number that grows with each install start, end or
failure, failure forgotten and file removal of that toolchain (a restarted hub's start above every
earlier run's). Install changes do not move `updatedAt`, so a client holding two rows of one
toolchain keeps the one with the larger `installRevision` (a response that says "installing" can
reach it after the push that says "failed"), and orders rows of equal revision by `updatedAt`.

Removing a version's files is refused while it installs (`versionInstalling`) and while a running
session holds it (`versionHeld`, naming the sessions). A hold is a session's claim on a version it
mounts, kept in the hub's memory and taken by its launch (below) before it asks for the install,
which waits behind any removal of that version under way, so a removal that passed its check a
moment before the hold puts nothing out from under the session; the launch's install brings the
version back. A launch keeps its hold only on a version it mounted: once the installs are answered it
lets go of any version that failed, is still installing or has left the catalog, so Remove files on
such a version is never refused for a session that has none of it. Removing the files leaves the version on the list; its next use installs it again.

## Launch

Every turn of a session starts the agent's CLI in a fresh sandbox, and that start is a launch
(`server/modules/toolchains/launch.ts`, called from `server/modules/claude/execute.ts` through
`stopBeforeSpawn.ts` `projectOrStopped`, after the project's services). For a session in a project
that picks toolchains, in order:

1. The picks are read from the project's own record (`projectToolchains`), the project id from the
   session's row, never from anything the agent supplies. A project with no picks touches nothing
   else, and its launch is exactly the one it had before toolchains.
2. A hold is taken on every picked version, holder the session's id, before any install is asked
   for.
3. Each version's install: answered at once when it is in place; started when it is not, its row
   going to every client as a Settings install's does (installing, then installed or failed, and an
   unverified version marked verified once it installs); joined when one is under way. A version
   whose last install failed is not retried by a launch, since a failure that repeats (a checksum
   that does not match) would download the release again on every turn; the owner retries it in
   Settings. The launch waits for the installs together, at most 60 seconds
   (`INSTALL_WAIT_MS`); an install still going then carries on in the background and is there from
   a later turn.
4. A writable launch (a worktree, or a session's scratch folder) gets its project's cache folder for
   each toolchain, made by the hub with mode 0700. A read-only launch (a project's shared folder, a
   consultant) gets none of it.

A picked version that failed, is still installing, or has left the catalog is missing: the launch
starts without it, never fails or waits longer for it, and the agent is told which and why, and its
hold is released as the launch returns. The holds on the versions mounted are released when the turn
ends, however it ends (a CLI that fails to start, a Stop while the installs are waited for, an
error), from the turn's `finally`.

### What the sandbox sees

`server/modules/claude/confine.ts` builds the sandbox from the launch's layout (`launchLayout`),
through the same `binds` of `SandboxSpec` (`server/modules/sandbox/bwrap.ts`) every other extra path
uses:

- each mounted install, read-only at its own path, `/toolchains/<name>/<version>`, so a write into it
  fails in the kernel;
- in a writable launch, the project's cache for each mounted toolchain, read-write at its own path,
  `/toolchains/.cache/<projectId>/<name>`;
- nothing else of the volume: no other version or toolchain, no other project's cache, no staging.
  bwrap makes the folders above each bound path in the sandbox's own read-only root.

PATH is, in order:

1. every mounted install's bin folders, toolchains in catalog order and the newest version first
   within one (by `server/modules/toolchains/versionOrder.ts`: numbers as numbers, a release after
   its pre-releases, a Python build tag last), so a plain `node` is the newest Node.js picked;
2. the versioned names (below), when there are any;
3. the bin folders of what the agent installs into its caches (`npm install -g`, `go install`,
   `cargo install`), after every verified install, so nothing an agent wrote into a cache that
   persists can stand in for one;
4. the hub's own PATH, which ends in `/usr/local/bun-node-fallback-bin`, the image's Bun-backed
   `node`.

bwrap starts outside the sandbox with this environment, and the cache bin folders in it are the
agent's to write, so the hub starts bwrap by its absolute path, found once on the hub's own PATH
(`bwrap.ts` `bwrapBinary`), never by name.

When a project picks more than one version of a toolchain, each version's main programs get a
versioned name, `<program>-<version>` (`node-22.11.0`, `go-1.27.3`, `python3-3.13.18+20261026`,
`rustc-1.99.1` and `cargo-1.99.1`): links in `$HOME/.toolchains/bin`, made by the hub in the launch's
scratch before the start, each to that version's program in its install. A toolchain with one version
mounted gets none, and a link is made only to a program the install holds. `npm`, `npx` and other
scripts run with the plain `node`; to build with a Rust other than the newest, the agent is told to
name its `rustc` as well as its `cargo` (`RUSTC=rustc-<version> cargo-<version> build`).

The environment is the project's secrets and services' variables under the hub's PATH and HOME
(`docs/services.md`), then each mounted toolchain's variables (its definition's, given its newest
install and its cache), then, set by the sandbox's relay, the proxy variables, which always win. A
variable a definition may not set (above) is dropped and logged.

### Caches

Package caches are persistent state an agent of the project can write, so one session's agent can
change what the next one installs. That is the same trust boundary as the project's own folder,
which its sessions already share; a cache never reaches another project. Isolation is by bind: each
project's cache is bound only into its own launches, at its own path, so another project's id is not
a secret.

- A writable launch's cache for a toolchain is `/toolchains/.cache/<projectId>/<name>`, kept across
  the project's sessions and shared by all its writable ones; every package manager in the catalog
  locks its cache for concurrent use. With real Go 1.27.3, `go build` of a hello world that imports
  one module took 3.47 seconds in a project's first launch and 0.14 seconds in its next, from a new
  folder (`git log --grep=toolchains-launch`).
- A read-only launch's cache is `$HOME/.toolchains/cache/<name>`, a folder of the launch's own
  scratch: empty at its start and gone with it, so a read-only session cannot leave anything behind
  for a writable one.
- Deleting a project deletes `/toolchains/.cache/<projectId>` (`removeProjectCaches`). The settings
  page's disk total counts installs only, not caches.

### The project's general cache

Every writable launch of a project (a worktree, never a read-only shared folder) also mounts that
project's general cache, so installs and tool caches are warm the way they are on a developer's
machine, though `/tmp` and HOME are new every launch and every worktree is new. Code:
`server/modules/sandbox/projectCache*.ts`, `worktreeMount.ts`, `worktreeDotCache.ts`.

- **`/cache`** is `/toolchains/.project-cache/<projectId>` on the same `toolchains_data` volume
  (so no compose change), read-write, never another project's. The launch's environment points at
  it: `BUN_INSTALL_CACHE_DIR=/cache/bun`, `XDG_CACHE_HOME=/cache/xdg`,
  `npm_config_cache=/cache/npm`, `ELAN_HOME=/cache/elan` (`/cache/elan/bin` last on PATH). HOME is
  still the launch's own scratch, so credentials, `.npmrc` and `~/.claude` never reach the cache.
- **The worktree is at `/work/repo`** inside every worktree launch, whatever its host path
  (`/worktrees/<uuid>`). Prettier's cache stores absolute paths and only hits when the checkout is
  at the same path; the same inside path never collides because each launch has its own mount
  namespace. The hub maps a path the agent sends (`/work/repo/...`) back to the host worktree
  wherever it reads one (`sandbox/worktreeMount.ts hubPathOf`: glob rules, live-work presence,
  share_image and share_file) and shows the agent `/work/repo` where it names its worktree. The
  worktree (and its `.cache` bind) is also mounted at its host path, read-write or read-only as at
  `/work/repo`, so a session that started before this existed and resumes with `/worktrees/<uuid>/...`
  paths in its history still reaches its files; those paths reach the same files the hub always
  confined and glob-checked, and `git worktree list` sees the path it recorded.
  `.git` still points at the repository bound read-only at its own path
  (`/worktrees/.repos/<id>.git`), so git works inside; the repository's backlink to the host path
  is only read by `git worktree list` and `prune`, which the hub runs host-side.
- **`<worktree>/.cache`** is a bind of the launch's own copy of the project's shared `.cache`
  (`/toolchains/.project-cache/<projectId>.dot-cache`, outside `/cache`, so no agent writes it),
  so `--cache --cache-strategy content --cache-location .cache/<tool>` is warm in a new worktree
  with no repository change. Prettier fails (exit 1, "isn't a valid JSON file") on a torn cache
  file, and its cache and cspell's are rewritten whole, not atomically; one session stopped
  mid-write would break every other session. So a launch gets a copy
  (`/toolchains/.project-cache/<projectId>.launches/<id>`) and, once the launch's sandbox process has
  exited (`claude/confine.ts` hands it to the cache, which waits for it after the turn ends, kills it
  after 10 s and publishes when it exits), each entry it
  changed is published back by an atomic rename, a file that does not parse as complete JSON being
  dropped. The publish never follows a symlink: links in the copy are left out. Two sessions ending at once: the last one wins, whole. A launch folder left by a hub
  that stopped is swept at the next launch.
- **Cap and eviction.** `PROJECT_CACHE_CAP_BYTES` (20 GiB per project, in
  `sandbox/projectCacheConfig.ts`). At the start of each writable launch (at most once per five
  minutes per project) the cache's units are measured: each folder directly under `/cache`, and
  each folder under `xdg` (a symlink there is a unit itself, never followed) and under the shared
  `.cache`, since deleting part of a tool's cache corrupts
  it and deleting all of it only makes that tool cold. Over the cap, the least recently used units
  are deleted until the total is under 90% of it. A unit's recency is the newest file access or
  modification time in it (folders' own access times are ignored, because the scan itself reads
  them); with `relatime` an access is recorded at most about once a day, so this is a day-grained
  LRU, and a volume mounted `noatime` makes it least recently written. A unit used in the last hour
  is never evicted, so the cap is soft: a run can exceed it, and the next launch trims it. Recency
  cannot say that a unit is in use, so the scan also waits for a quiet cache: it runs only when no
  launch of the project is live (`sandbox/projectCacheUse.ts`, held from the launch's start until
  its sandbox has exited), and a launch starting during a scan waits for it. A project that always
  has a launch live is not trimmed until a gap.
- **Not in it:** secrets. A project's agents share its secrets already; the cache holds package
  downloads and tool caches, so one session's agent can poison what the next installs (the trust
  boundary of the project's own folder).
- Deleting a project deletes its general cache with its toolchain caches (`removeProjectCaches`).

A launch's scratch, and any tree an agent wrote that the hub deletes (a session's scratch folder, a
worktree), is removed by `server/modules/sandbox/removeTree.ts`: when a plain recursive removal is
refused, every folder in the tree is made writable by its owner, never following a symlink even if
the tree changes under it (each folder is opened with `O_PATH | O_NOFOLLOW` and changed through
`/proc/self/fd`), and the removal runs again, so a folder an agent made read-only (Go's module cache,
or `chmod 555`) cannot leave the tree behind.

### What the agent is told

The system prompt gets a `toolchains` block for a launch whose project picks any
(`server/modules/toolchains/prompt.ts`, after the hub's fixed blocks and before the agent's own
prompt; `server/modules/claude/platformPrompt.ts` `launchBlocks`), worked out from the same layout
the sandbox is built from: each mounted toolchain's versions, what the plain names run, the versioned
names, where its cache is and whether it is kept (a toolchain with no cache says nothing of one), and
the definition's note, which is its usage: for Playwright the two full-page screenshot commands
(1440 and 400 wide) and how to run end-to-end tests (above); for ffmpeg a transcode, a frame grab and
a probe; for Blender a headless render of a `.blend` and of the default cube; for Inkscape SVG to PNG
at a width and to PDF; each with how to show the owner the result with `share_image`. The
commands in each note were run verbatim through the real installer and a sandbox built from the
launch's own layout (`.claude/spikes/media-tools-findings.md` section 8). Each missing version
and why, in plain words. Every installed toolchain
the project picks no version of is listed as available, not attached, with its installed versions
and the instruction to ask the owner to attach it (through the dispatching agent, if there is one),
so a project with no picks gets the block too; a session with no project gets none. The agent's context breakdown is worked out per agent, not per launch, so it does not count
this block.

An agent with the `Bash` tool also gets a `shell-waiting` block (`platformPrompt.ts` `SHELL_WAITING_NOTE`):
Monitor is not available, so wait in the foreground or with `hub-wait` (below); a hand-written
`until`/`while … sleep` loop is refused. The time limit of one Bash call is the hub's
`waitTimeoutSeconds`: the run's environment sets the CLI's `BASH_DEFAULT_TIMEOUT_MS` and
`BASH_MAX_TIMEOUT_MS` to it when the run starts (`server/modules/claude/bashTimeout.ts`); the idle
watch below returns a call before that limit when its command has stopped doing anything.

### Idle watch: `hub-run` and `hub-wait`

A Bash call that never returns (a script whose open handle keeps it alive, a wait loop whose job
died) holds the agent for the whole 30 minutes. The hub detects idleness, never duration: a command
that is busy for hours is left alone, and nothing is guessed about how long a command should take.
It nudges the agent and leaves the process running; the agent decides. All of it is in
`server/modules/bashIdle/`.

- **Hook** (`hook.ts`, a `PreToolUse` hook on `Bash` in work sessions). A command with a
  hand-written `until`/`while … sleep … done` loop is denied, with a reason that names
  `hub-wait --pid`, `--log … --ok/--fail` and `--until` (`refusal.ts`; a text check, so a quoted
  string holding such a loop is refused too, and heredoc bodies are not read). Any other command gets one
  line in front, `( setsid hub-run guard $$ … & )`, and is otherwise untouched: it runs in the CLI's own
  shell, so its output, exit code, `cd` and the CLI's working-directory tracking are as without the hook.
  A call with `run_in_background` is neither refused nor guarded.
- **Guard** (`run/guard.ts`). Started per call, in a session of its own. Each poll it samples the
  shell's tree (its descendants and the members of its process group, from `/proc`, `run/tree.ts`)
  for CPU, and the size of the file the shell's output goes to (the CLI sends a call's output to a
  file). A tree using under 1% of a core, with no new output, for 5 minutes (`run/idle.ts`; CPU is judged
  over a trailing 30 s) is idle. The guard then appends the nudge (`run/messages.ts`) to the call's
  output and kills the shell, so the call returns (as an error, "Exit code 1": the nudge says it comes
  from the hub) while the command's processes go on in their group. The nudge gives how long it was
  idle, the PID (the shell's pid, which is its process group's id), the output so far and the commands
  below. CPU counts on its own: a command piped into `tail` shows no output until it ends. The
  guard leaves when the shell does, and counts a tree holding a running `hub-wait` as active, which
  watches for itself.
- **`hub-wait`** (`run/wait.ts`). `--pid PID`, `--file`/`--log FILE` with `--ok`/`--fail` regular
  expressions (fail is tried first), and `--until 'check'` (run with `sh -c` every second, success on
  exit 0). It returns on success (exit 0), failure (1), the process ending (0, or 1 when `--ok` never
  matched), idleness (3, the process still running) or an idle kill (4), and shows the output that is
  new since its last look. Idleness is the guard's rule counted from the call's start. The state is
  one file per process group (`run/state.ts`, in the sandbox's `/tmp`): the guard's return counts as
  the first idle report, hub-wait's counts as the next, and **the second report on the same process
  kills it**, the result saying so. Activity seen while waiting starts the count again.
- **`hub-run --stop PID`** (`run/stop.ts`) kills the whole tree: SIGTERM to the group PID leads and to
  every process under it (a child in a session of its own included), SIGKILL after a grace period.
  It refuses a PID that is the caller or one of its ancestors (the shell, the program that runs the
  agent) and any PID of 1 or below.
- **Delivery** (`launch.ts`, `claude/confine.ts`). The `run/` folder (only Node built-ins, run by
  Bun like the relay) is bound read-only into the sandbox; `hub-run` and `hub-wait` are two shell
  scripts in `HOME/.hub-bin`, first on the agent's PATH. Processes an agent started still end with
  its run.
- **Settings for tests** (`run/config.ts`): `HUB_IDLE_SECONDS` (300), `HUB_IDLE_POLL_MS` (2000),
  `HUB_IDLE_CPU_PERCENT` (1), `HUB_IDLE_STOP_GRACE_MS` (2000), `HUB_IDLE_STATE_DIR`.

## Endpoints

Under `/api/v1`, for any signed-in user, as Services' settings are; a project's picks are its
owner's alone, and another user's project answers 404. `shared/validation/Toolchains.ts` has every
body and answer.

| method and path                                   | what it does                                                         |
| ------------------------------------------------- | -------------------------------------------------------------------- |
| `GET /toolchains`                                 | every toolchain's row, in catalog order, and the cache's disk total  |
| `PATCH /toolchains/:toolchain`                    | turns the switch on or off (`{ enabled }`)                           |
| `POST /toolchains/:toolchain/check-version`       | looks a version up at its vendor and saves nothing (`{ version }`)   |
| `POST /toolchains/:toolchain/versions`            | adds a version after its lookup; 201 with the row and the lookup     |
| `DELETE /toolchains/:toolchain/versions/:version` | takes a version off the list; its files stay                         |
| `POST …/versions/:version/install`                | installs now, or retries a failure; 202 with the version installing  |
| `DELETE …/versions/:version/files`                | deletes the version's install from the cache                         |
| `GET /projects/:id/toolchains`                    | the project's picks                                                  |
| `PUT /projects/:id/toolchains`                    | replaces the project's picks (`{ picks: [{ toolchain, version }] }`) |
| `GET /projects/:id/toolchains/missing`            | the toolchains its repo's root needs that no pick covers             |
| `GET /agents/:id/toolchain-request-setting`       | whether the agent may ask for a toolchain (`toolchain_request`)      |
| `PUT /agents/:id/toolchain-request-setting`       | switches that on or off (`{ canAsk }`); off withdraws its requests   |

`GET /projects/:id/toolchains/missing` reads only the root of the default branch in the hub's
repository: `Cargo.toml` needs rust, `package.json` node, `pyproject.toml` python, `go.mod` go. A
`package.json` needs node unless the repo is Bun-only: `bun.lock` or `bun.lockb` at the root and no
`engines.node` and no `.nvmrc`. The
answer is `{ projectId, commit, missing: [{ toolchain, label, file }] }`, empty when nothing is
missing; a repository the hub cannot read (not ready, not the hub's checkout, no default branch, a
git failure) answers 409 `repoUnreadable`, never an empty list.

A version in a path is its canonical form, URL-encoded (Python's `+` is `%2B`). Every write answers
the full row, which the client swaps in. What finishes after the response, an install ending
installed or failed, goes out as a `rowUpdated` of kind `toolchain` carrying the fresh row, to every
signed-in client, as does every other change to a toolchain's row (its settings, a version's files
removed, the projects that pick a version); a project's new picks go to its owner's clients as one of
kind `projectToolchains`. A refusal answers 400, 404 or 409 with a stable `code`.

## Asking for a toolchain

Every agent has the hub tool `toolchain_request` (always on, `shared/validation/Claude.ts`
`alwaysOnHubTools`): it asks the owner to attach one toolchain version to the project of the agent's
own session, with a reason. The request is a library change of kind `toolchain`
(`server/modules/toolchains/toolchainRequestSpec.ts`), so the Inbox, the approval and rejection with
a note, the cap of 25 waiting changes per agent and a new request replacing the agent's waiting one
are the library's own. The call never waits: it answers "submitted as request N", and the owner's
decision reaches the agent as a hub message. An approval adds the version to the project's picks
(the same write as `PUT /projects/:id/toolchains`, keeping the picks it has), so the agent's next
step is launched with the toolchain mounted; a rejection changes nothing.

A request is refused when it is made, with the reason named and what is available listed, for: a
session with no project, a toolchain not in the catalog, a toolchain switched off, a version not on
the toolchain's allowed list, a version the project has attached already, and an agent the owner
switched asking off for (the setting routes above; an owner-only switch, off withdraws the agent's
waiting requests and tells it). An approval is refused again, leaving the request pending, when the
toolchain has since been switched off, the version left the list, the project is gone or already
has it.

## Screens

The client is `client/src/features/toolchains/`, shaped like Services' (`api/`, `components/`,
`logic/`), built from the approved mockups in `docs/mockups/toolchains/`. Both screens read over GET
on load and keep what they show live from the app shell's socket (`api/useToolchainsSocket.ts`): a
pushed `toolchain` row lands on its card, a pushed `projectToolchains` on its tab, and every open
after a gap reads them again. A write swaps the hub's answer in with no refetch. A toolchain's row
carries no time except when its settings changed, so a row dated the same as the held one replaces
it (that is how an install's end lands); an older one is dropped.

**Settings › Toolchains** (`/settings/toolchains`, `ToolchainsPage.tsx`, after Services in the
sidebar, which carries a red count of failed versions):

- The header counts installed, installing, failed (a link that walks the failed versions, each row
  answering to `#<toolchain>-<version>`) and allowed versions. The disk panel sums the rows' sizes
  rather than reading the answer's total, since a pushed row carries none, and splits them by
  toolchain.
- "Built into the image" lists Bun, git and curl behind the Switch atom's `locked` look. The hub
  does not report their versions, so `logic/catalogText.tsx` types them (what the image's `bun`,
  `git` and `curl` print) and a change to the image changes them there.
- A card per catalog toolchain: its switch, then a table of its versions (a switched-off toolchain
  lists its allowed versions as chips). A row shows the install state, its size, the projects that
  pick it, and its buttons: Remove files once something is on disk (also over a folder the hub did
  not install), Retry on a failed install, and Remove from list, which is blocked, with the reason on
  the row and in a tip, while a project picks the version. A failed row opens under itself with what
  the hub found (`failure.message`) and what to do next. The hub reports no progress, so an
  installing row shows an indeterminate bar.
- Add version judges what the browser can know (the form, a repeat, a full list) as the owner
  types, and once the field holds still asks the hub to check the version at its vendor
  (`check-version`, above), saving nothing. The line under the field says the answer: "Node 22.12.0
  is on nodejs.org", or, while the hub asks, that it is checking. A version the vendor does not
  list is refused at the field and Add goes off; one the vendor could not be asked about shows a
  warning and says it is saved without the check and checked at first use. Add saves the version
  and closes the dialog either way; the hub looks it up again, and a refusal then (the vendor
  lacking it by now) shows at the field.

**A project's Toolchains tab** (`/projects/:id/toolchains`, a tab after Credentials with the number
of picks): a group per toolchain that has allowed versions, a box per version, saved at once as the
whole list. The list being saved shows while it is on its way, and a refusal puts the hub's list
back. A switched-off toolchain is a group with its reason and no boxes; with nothing allowed
anywhere the tab says so and links to Settings.

The words come from three places. `logic/refusals.ts` words each refusal code the owner can reach
(`toolchainInUse`, `versionNotFound`, `versionAlreadyAllowed`, `tooManyVersions`, `versionInvalid`,
`versionInUse`) against the row it was pressed on, and each install failure code as a title and
a next step; any other refusal, `versionHeld` among them (only the hub knows the sessions), shows the
hub's own message. `logic/catalogText.tsx` has each toolchain's name, its lines and its examples; one
the client has no entry for reads the hub's label and vendor.

## Layout

The layout is a contract (`server/modules/toolchains/paths.ts` is the one place it is written):

```
/toolchains/                       TOOLCHAINS_ROOT, the toolchains_data volume, owned by bun
  <name>/<version>/                one install, read-only (folders 0555, files without write bits)
  <name>/<version>/.install.json   its pin
  .staging/                        installs and removals under way
  .cache/<projectId>/<name>/       one project's cache for one toolchain (folders made 0700)
  .project-cache/<projectId>/      one project's general cache, mounted at /cache (below)
  .project-cache/<projectId>.dot-cache/   the project's shared worktree .cache (hub-only)
  .project-cache/<projectId>.launches/<id>/   one launch's own copy of the worktree .cache
```

The volume is created and owned by `bun` in the image, as `/workspaces` and `/worktrees` are, so it
starts writable. A name or a version becomes a path segment only in the form
`[A-Za-z0-9][A-Za-z0-9.+_-]*`, at most 64 characters, so neither can be `.`, `..` or hold a slash,
and a project id only as a positive whole number. The sandbox binds an install and a cache at this
same path, and what a build records (a venv's interpreter link, an absolute path in a build cache)
points into it, so an install never moves while a project uses it.
