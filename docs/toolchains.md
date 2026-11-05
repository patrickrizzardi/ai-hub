# Toolchains

<!-- cspell:words cgo cpython GOCACHE GOFLAGS GOPATH GOTOOLCHAIN libatomic libc modcacherw pycache rustc venv zstd -->

Reader: an engineer building or changing the Toolchains feature (the settings, a project's picks
and the sandbox's mounts are built on what is here), and the one who maintains it later.

A toolchain is a program an agent runs that the image does not ship: Node, Python, Go and Rust
first. The hub downloads the vendor's official release, checks it against the vendor's checksum,
unpacks it into a cache volume and keeps it there, read-only, one folder per version. Unlike a
service there is nothing to start or provision; a toolchain is a sibling of Services, not a kind
of service. A fifth toolchain is one definition file and one registry line. Linux x86_64 with glibc
is the only platform, since it is the hub's image's.

Evidence for the choices below is in `.claude/spikes/toolchains-findings.md`. Decided:
`git log --grep=toolchains-installer`.

## The image

The image carries what the toolchains need from the system and cannot bring themselves:
`libatomic1` (official Node does not start without `libatomic.so.1`), and `gcc` with `libc6-dev`,
the C linker and glibc's development files that a Rust build on the gnu target links with, as cgo,
node-gyp and Python C extensions do. They add about 304 MB. The image's GNU tar unpacks every
archive; it has gzip and no xz or zstd, so every archive the catalog takes is a `.tar.gz`.

## The catalog

The catalog is code: a registry (`server/modules/toolchains/registry.ts`) of definitions, one file
per toolchain in `definitions/`, listed in the order the Settings page will list them: Node,
Python, Go, Rust. A definition (`definition.ts`) declares:

- its catalog key (lowercase; also its folder name in the cache), its label, and its vendor as the
  owner reads it;
- the origins the hub may reach for it, every redirect target included, as bare `https://` origins;
- the one canonical form of its versions, which is also the version's folder name;
- where a version is looked up and how to read the answer (below);
- the archives one version is made of, each with the vendor's sha256 for it, its listed length
  where the vendor lists one, how many leading folders tar strips, and, for an archive only part of
  which is the toolchain, the one folder to unpack and the bookkeeping files to drop after;
- the install's folders that go on PATH, and the variables a launch sets, as a pure function of the
  install's path and a cache folder the caller provides for that toolchain alone
  (`launchEnvironment` puts the install's bin folders first, then the cache's).

The registry checks each definition as it is listed, so a malformed one fails the hub's start: a
name in the catalog's grammar, at least one origin and every one a bare HTTPS origin (scheme, host,
optional port, nothing else), and bin folders inside the install. HTTPS is enforced there, once;
the fetch follows a definition's origins exactly.

| toolchain | vendor                                                                                 | version form                                                | origins                                                          | archives and checksums                                                                                              |
| --------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Node.js   | nodejs.org                                                                             | `26.13.0`                                                   | nodejs.org                                                       | `node-v<version>-linux-x64.tar.gz`, its line in the release's `SHASUMS256.txt`                                      |
| Python    | python-build-standalone, Astral's relocatable CPython builds on GitHub, not python.org | `3.13.18+20261026`: the CPython version and the release tag | api.github.com, github.com, release-assets.githubusercontent.com | `cpython-<python>+<tag>-x86_64-unknown-linux-gnu-install_only.tar.gz`, its line in the release's `SHA256SUMS`       |
| Go        | go.dev                                                                                 | `1.27.3` (also `1.20`, `1.28rc1`), without `go`             | go.dev, dl.google.com                                            | `go<version>.linux-amd64.tar.gz`, its sha256 and length in go.dev's every-release JSON                              |
| Rust      | static.rust-lang.org                                                                   | `1.99.1`, a numbered stable release                         | static.rust-lang.org                                             | three components, `rustc`, `cargo` and `rust-std` for `x86_64-unknown-linux-gnu`, each with its `.sha256` beside it |

Every checksum comes from the vendor's own host (Go's from go.dev, for an archive on dl.google.com),
so it proves the download is what the vendor serves, not who made it. Node's and Rust's OpenPGP
signatures are not checked; python-build-standalone publishes none.

What a launch gets from each, from the findings' measured runs:

- **Node.js:** `bin` on PATH; `npm_config_cache` and `npm_config_prefix` in the cache, with the
  prefix's `bin` on PATH (the install is read-only, so `npm install -g` writes there);
  `NODE_USE_ENV_PROXY=1`, without which Node's own `fetch` has no DNS in the sandbox. This is the
  real Node, ahead of the image's Bun-backed `node` shim on PATH.
- **Python:** `bin` on PATH; `PIP_CACHE_DIR` in the cache. Packages go into a venv in the project.
- **Go:** `bin` on PATH; `GOPATH` and `GOCACHE` in the cache, with `GOPATH/bin` on PATH;
  `GOFLAGS=-modcacherw`, since Go makes its module cache read-only and a read-only folder in a
  launch's scratch or a worktree cannot be deleted; `GOTOOLCHAIN=local`, so a `go.mod` asking for a
  newer Go does not make Go download one.
- **Rust:** `bin` on PATH; `CARGO_HOME` in the cache, with its `bin` on PATH. `target/` is the
  project's.

## Versions and the lookup

A version the owner adds is looked up at its vendor before it is saved, once the settings that save
one are built (`server/modules/toolchains/versions.ts`, `versionChecker()`), from the hub's
container, within 5 seconds:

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

## Installing

`server/modules/toolchains/install.ts` installs one version, and nothing the hub installs ever runs
outside the sandbox: run unconfined, a toolchain writes into the cache (Python's `__pycache__`), so
the hub executes no downloaded file, a version probe included. An install, in order:

1. The definition names the version's archives and the vendor's sha256 for each, read from the
   vendor (`vendor.ts`: GET only, the definition's origins only, bodies capped at 8 MB, 30
   seconds). A vendor that publishes no checksum for an archive refuses the install before anything
   is downloaded.
2. A fresh staging folder under `/toolchains/.staging/`, on the same volume as the installs.
3. Each archive is streamed to a file there while it is hashed. Nothing reads it as an archive
   until its sha256 matches the vendor's, its length is the vendor's listed length (Go lists one),
   and it is as long as its own Content-Length said. A download is cut off past 1 GiB, or past the
   vendor's listed length, and has 10 minutes.
4. The image's tar unpacks it into a fresh, empty folder of its own in staging, with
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
5. That folder is walked on its own (`tree.ts`) and the install is refused for anything that is
   not a file, a folder or a symlink (a fifo, a socket, a device); a setuid, setgid or
   world-writable mode; a file with more than one name (a hard link); a folder the hub cannot
   read; or a symlink that is absolute, loops, or leads outside the folder when followed as the
   kernel follows it, through every symlink on the way. A symlink inside it to something it does
   not hold is allowed. Then a Rust component's `manifest.in`, which every component has, is
   dropped, and the folder is merged into the install's tree: a folder both hold is merged, and
   any other path an earlier archive already brought refuses the install, so nothing is ever
   written through a symlink. Once every archive is in, the whole tree is walked again by the same
   rules (a symlink that led nowhere in its own archive can lead out beside another), and
   everything below its root is made read-only.
6. The pin, `.install.json`, is written into the tree (below). An archive that brings its own
   `.install.json` is refused.
7. One rename moves the tree to `/toolchains/<name>/<version>`, and the root is made read-only.

Any refusal or failure deletes the staging folder, so an install that did not finish leaves nothing
at its path and nothing in staging. A crash midway leaves only a staging folder:
`sweepToolchainStaging()` deletes everything in `/toolchains/.staging/`, read-only folders
included, and is for the hub's start, before its first install.

One install or removal of a version runs at a time in the hub's process: two callers asking for one
version share its download, and a removal waits for an install under way. An install of a version
already in place downloads nothing. A second process installing the same version at once loses the
rename and takes the winner's install.

Removing a version moves its folder into staging, then deletes it, so it is gone from its path at
once and another version's folder is never touched. What was built against it breaks: a venv links
its interpreter to the absolute path.

The pin records, for each archive, the address it was downloaded from (before any redirect), the
sha256 it matched and its length, with the toolchain's name, the version and when it was installed.
A folder at an install's path with no pin naming that toolchain and version is not taken for an
install; it is refused until it is removed.

## Layout

The layout is a contract (`server/modules/toolchains/paths.ts` is the one place it is written):

```
/toolchains/                       TOOLCHAINS_ROOT, the toolchains_data volume, owned by bun
  <name>/<version>/                one install, read-only (folders 0555, files without write bits)
  <name>/<version>/.install.json   its pin
  .staging/                        installs and removals under way
```

The volume is created and owned by `bun` in the image, as `/workspaces` and `/worktrees` are, so it
starts writable. A name or a version becomes a path segment only in the form
`[A-Za-z0-9][A-Za-z0-9.+_-]*`, at most 64 characters, so neither can be `.`, `..` or hold a slash.
Once the sandbox mounts toolchains it binds an install at this same path, and what a build records
(a venv's interpreter link, an absolute path in a build cache) points into it, so an install never
moves while a project uses it.
