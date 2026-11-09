# Toolchains

<!-- cspell:words cgo cpython GOCACHE GOFLAGS GOPATH GOTOOLCHAIN libatomic libc modcacherw pycache rustc venv zstd chromium fontconfig libgbm libllvm mesa gallium liberationfonts dejavu libz -->

Reader: an engineer building or changing the Toolchains feature (the sandbox's mounts and the
settings and project screens are built on what is here), and the one who maintains it later.

A toolchain is a program an agent runs that the image does not ship: Node, Python, Go and Rust
first, then Playwright, a browser kit. The hub downloads the vendor's official release, checks it against the vendor's checksum,
unpacks it into a cache volume and keeps it there, read-only, one folder per version. Unlike a
service there is nothing to start or provision; a toolchain is a sibling of Services, not a kind
of service. A sixth toolchain is one definition file and one registry line. Linux x86_64 with glibc
is the only platform, since it is the hub's image's.

Evidence for the choices below is in `.claude/spikes/toolchains-findings.md`. Decided:
`git log --grep=toolchains-installer`.

## The image

The image carries what the toolchains need from the system and cannot bring themselves:
`libatomic1` (official Node does not start without `libatomic.so.1`), and `gcc` with `libc6-dev`,
the C linker and glibc's development files that a Rust build on the gnu target links with, as cgo,
node-gyp and Python C extensions. They add about 304 MB. The image's GNU tar unpacks the
`.tar.gz` archives; it has gzip and no xz or zstd, so every tarball the catalog takes is a
`.tar.gz`. The one other kind, `.zip`, the hub unpacks itself (`zip.ts`, below), so the image has
no `unzip`.

Playwright's browser needs 17 more packages, 46 with what they depend on, installed in a second apt
layer of the Dockerfile with `--no-install-recommends` (about 314 MB: `libgbm1` depends on
`mesa-libgallium`, which brings `libllvm19`, 127 MB, and `libz3-4`, 27 MB). They are in the image and
not in the toolchain's folder because the dynamic loader finds them in the image: a launch may not
set `LD_LIBRARY_PATH` (the `LD_` names are the confinement's, `definition.ts` `mayLaunchSet`), and
`dpkg --force-depends` or stubs leave apt reporting broken packages for every later layer. A
sandbox that never picks Playwright carries them unused.

## The catalog

The catalog is code: a registry (`server/modules/toolchains/registry.ts`) of definitions, one file
per toolchain in `definitions/`, listed in the order the Settings page will list them: Node,
Python, Go, Rust. A definition (`definition.ts`) declares:

- its catalog key (lowercase; also its folder name in the cache), its label, and its vendor as the
  owner reads it;
- the origins the hub may reach for it, every redirect target included, as bare `https://` origins;
- the one canonical form of its versions, which is also the version's folder name;
- where a version is looked up and how to read the answer (below);
- the archives one version is made of, each with the digest it must have (the vendor's sha256, npm's
  sha512, or one the definition pins), its kind (`tar.gz` or `zip`), its listed length where there
  is one, how many leading folders are stripped, the folder of the install it unpacks into, and,
  for an archive only part of which is the toolchain, the one folder to unpack and the
  bookkeeping files to drop after;
- optionally, files the hub writes into the install from the definition's own text, before any
  archive (Playwright's launcher and `fonts.conf`);
- the install's folders that go on PATH, and the variables a launch sets, as a pure function of the
  install's path and a cache folder the launch provides for that toolchain alone, with the bin
  folders in that cache that go on PATH;
- its main programs, which get a versioned name when a project picks more than one version (below),
  and what the agent is told: what its cache holds (none, for a toolchain that keeps nothing
  there), and anything else about running it.

The registry checks each definition as it is listed, so a malformed one fails the hub's start: a
name in the catalog's grammar, at least one origin and every one a bare HTTPS origin (scheme, host,
optional port, nothing else), bin folders and main programs inside the install, and a launch
environment that sets no variable the hub's confinement owns, none another definition sets, and only
absolute PATH folders. HTTPS is enforced there, once; the fetch follows a definition's origins
exactly. The variables a definition may not set are the ones a project secret may not
(`shared/validation/Secret.ts` `isReservedEnvName`: `HOME`, `TMPDIR`, `PATH`, the proxy variables,
the loader's, the CLI's), since a launch's variables reach bwrap and the CLI as well as the agent's
commands, with one exception: `NODE_USE_ENV_PROXY`, which loads no code. The environment is checked
by calling it once with stand-in paths, and a launch drops any such variable again whatever paths it
is called with.

| toolchain  | vendor                                                                                 | version form                                                | origins                                                                                                                                         | archives and checksums                                                                                              |
| ---------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Node.js    | nodejs.org                                                                             | `26.13.0`                                                   | nodejs.org                                                                                                                                      | `node-v<version>-linux-x64.tar.gz`, its line in the release's `SHASUMS256.txt`                                      |
| Python     | python-build-standalone, Astral's relocatable CPython builds on GitHub, not python.org | `3.13.18+20261026`: the CPython version and the release tag | api.github.com, github.com, release-assets.githubusercontent.com                                                                                | `cpython-<python>+<tag>-x86_64-unknown-linux-gnu-install_only.tar.gz`, its line in the release's `SHA256SUMS`       |
| Go         | go.dev                                                                                 | `1.27.3` (also `1.20`, `1.28rc1`), without `go`             | go.dev, dl.google.com                                                                                                                           | `go<version>.linux-amd64.tar.gz`, its sha256 and length in go.dev's every-release JSON                              |
| Rust       | static.rust-lang.org                                                                   | `1.99.1`, a numbered stable release                         | static.rust-lang.org                                                                                                                            | three components, `rustc`, `cargo` and `rust-std` for `x86_64-unknown-linux-gnu`, each with its `.sha256` beside it |
| Playwright | npm, Chrome for Testing and the fonts' GitHub releases                                 | `1.65.0`, a playwright-core version the hub has a row for   | registry.npmjs.org, cdn.playwright.dev, storage.googleapis.com, github.com, objects.githubusercontent.com, release-assets.githubusercontent.com | four archives, one kit (below): npm's sha512, and sha256s the definition pins                                       |

Every checksum but Playwright's browser and fonts comes from the vendor's own host (Go's from go.dev,
for an archive on dl.google.com), so it proves the download is what the vendor serves, not who made
it. Node's and Rust's OpenPGP signatures are not checked; python-build-standalone publishes none.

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
  project's. Main programs: `rustc` and `cargo`.
- **Playwright:** `bin` on PATH, holding `playwright`; `PLAYWRIGHT_BROWSERS_PATH` and
  `FONTCONFIG_FILE` pointing into the newest install, and `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`, since
  the install is read-only. It keeps nothing in its cache. Main program: `playwright`.

## Playwright

Playwright is the project's browser automation: end-to-end tests and screenshots alike. A project
that picks it gets the whole kit, as one install of one version, never a part of it:

```
/toolchains/playwright/<version>/
  core/                                     playwright-core (the CLI cli.js, and the library)
  browsers/chromium_headless_shell-<rev>/
    chrome-headless-shell-linux64/          the browser, in the layout Playwright looks for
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
- **The fonts** are Liberation Sans, Serif and Mono and DejaVu Sans, from their projects' GitHub
  releases, with a sha256 and length pinned in `FONTS`. The image has no fonts, and with none
  Chromium draws generic families as blanks. The Debian packages the fonts are also in are packed with
  xz, which the image's tar cannot read. `fonts.conf` finds them relative to itself, aliases
  sans-serif, serif and monospace to them, and keeps Chromium's font cache in `/tmp`. No emoji and no
  CJK.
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
and take its sha256 and length. Add a row to `RELEASES`. Check that the zip's top folder is still
`chrome-headless-shell-linux64`, that `ldd` on `chrome-headless-shell` reports no library the image
lacks (if it does, the Dockerfile's apt layer gets the package), and install it through the hub once.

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
   its tree the files the definition writes itself, if it has any.
3. Each archive is streamed to a file there while it is hashed. Nothing reads it as an archive
   until its digest matches, its length is the listed length (Go and Playwright's pins list one),
   and it is as long as its own Content-Length said. A download is cut off past 1 GiB, or past the
   listed length, and has 10 minutes.
4. A `.tar.gz` is unpacked by the image's tar, a `.zip` by the hub (below), into the archive's own
   fresh, empty folder in staging (inside it, the folder the archive is `into`), with
   `--no-same-owner`, `--same-permissions` (the archive's modes are kept, so the check below sees a
   setuid, setgid or world-writable bit the archive asked for; without it tar strips them
   silently), `--keep-old-files` (a duplicate member fails the install instead of replacing a file)
   and `--delay-directory-restore`. The hub decompresses the archive itself and feeds tar through a
   count: an unpack that runs past 2 minutes, or past 10 times the archive's download (64 MiB at
   the least; the real toolchains unpack to 3 to 3.6 times), is stopped and the install refused.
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
   not hold is allowed. Then a Rust component's `manifest.in`, which every component has, is
   dropped, and the folder is merged into the install's tree: a folder both hold is merged, and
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
already in place downloads nothing. A second process installing the same version at once loses the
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
  when it failed. It is kept in the hub's memory until the install is retried or the hub restarts.
  A folder at the path that the hub did not install also reads failed (`notHubInstall`) until its
  files are removed.

The volume is the truth for installed: the state is read from the version's pin on every look, so it
holds whoever installed the version and across restarts, and an install's own size is summed into
the toolchain's and the hub's disk totals without walking the cache. A version that leaves the list
keeps its files; its row stays on the page (not allowed, still installed, still counted) until its
files are removed.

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
the definition's note, which for Playwright is its usage: the two full-page screenshot commands (1440
and 400 wide), how to show the owner a screenshot with `share_image`, and how to run end-to-end
tests (above); each missing version
and why, in plain words; and the owner's word on git: use the hub's git tools rather than git in the
shell, since the shell's git can only read the repository the hub owns. A project with no picks gets
no block. The agent's context breakdown is worked out per agent, not per launch, so it does not count
this block.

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

A version in a path is its canonical form, URL-encoded (Python's `+` is `%2B`). Every write answers
the full row, which the client swaps in. What finishes after the response, an install ending
installed or failed, goes out as a `rowUpdated` of kind `toolchain` carrying the fresh row, to every
signed-in client, as does every other change to a toolchain's row (its settings, a version's files
removed, the projects that pick a version); a project's new picks go to its owner's clients as one of
kind `projectToolchains`. A refusal answers 400, 404 or 409 with a stable `code`.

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
```

The volume is created and owned by `bun` in the image, as `/workspaces` and `/worktrees` are, so it
starts writable. A name or a version becomes a path segment only in the form
`[A-Za-z0-9][A-Za-z0-9.+_-]*`, at most 64 characters, so neither can be `.`, `..` or hold a slash,
and a project id only as a positive whole number. The sandbox binds an install and a cache at this
same path, and what a build records (a venv's interpreter link, an absolute path in a build cache)
points into it, so an install never moves while a project uses it.
