# Spike: official toolchains run read-only inside the agent sandbox

<!-- cspell:words cgo gnueabi libatomic libgcc lld modcacherw musl pycache rlib rustlib rustc sumdb venv xattrs -->

For the engineer writing the Toolchains feature (`docs/toolchains.md`; the parked entry that asked
for it, "A confined agent has only the tools the image ships", closed when the client landed).
Every claim below comes from a run on 2026-11-05 in the `toolchains` worktree
(`toolchains-bbe2cf67`), in one-off `server` containers started from compose with the server's
`security_opt`, user `bun`, plus a throwaway override (`toolchains/compose.spike.yml`) that adds a
named volume at `/toolchains`. Base image `ai-hub:latest` (`oven/bun:1.4.4`, Debian 13.7, x86_64
glibc). Versions run: Go 1.27.3, Node 26.13.0 (newest LTS), Rust 1.99.1 (stable), CPython 3.13.18
from python-build-standalone 20261026.

Every sandbox run used the production recipe: `sandboxArgs` from `server/modules/sandbox/bwrap.ts`
with a real `openEgress` proxy and the real `relay.ts`, called by `toolchains/sandbox-run.ts`. It
passes what `confinedSpawn` passes: a fresh scratch HOME at `/home/bun`, its own `/tmp`, the project
folder read-write, and each toolchain folder `--ro-bind`ed at its own path and put first on PATH.
`confinedSpawn` itself was not called, because it needs the Claude CLI and a token. The project
folders were plain folders under `/worktrees/spike/`, not registered worktrees.

## Verdict

The design holds for Go and Python as they ship. Node and Rust each need something from the base
image that the parked entry does not name.

- **Go and Python:** run read-only from the cache, build, and fetch their packages through the
  egress proxy.
- **Node:** does not start on today's image. It needs `libatomic.so.1`, a 45 KiB Debian package.
- **Rust:** `rustc` and `cargo` run, but a real `cargo build` needs a C linker and glibc's
  development files. That is `gcc` plus `libc6-dev`, which adds 304 MB to the image. Without them,
  the only build that works is a musl target with no build scripts and no proc-macros.
- **Downloads:** the hub can download every toolchain with a plain `fetch`, and all four vendors
  publish a sha256 that is easy to parse.
- **Unpacking:** GNU tar, already in the image, unpacks every archive; no `xz` or `zstd` is needed.
- **Per-launch HOME:** loses every package-manager cache. For Go it also leaks part of each launch's
  scratch folder in the hub's `/tmp`. That is a defect in `dropScratch`, and any agent can trigger it
  without a toolchain.

## 1. Does an unpacked toolchain run inside the sandbox?

| toolchain                            | starts | the real thing                                                                                       | result                                                                                                    |
| ------------------------------------ | ------ | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Go 1.27.3                            | yes    | `go get github.com/google/uuid@v1.6.0`, `go build`, run                                              | works; `CGO_ENABLED=0` on its own, since there is no `gcc`                                                |
| Node 26.13.0                         | **no** | `node -e`                                                                                            | `error while loading shared libraries: libatomic.so.1`                                                    |
| Node 26.13.0 + `libatomic1`          | yes    | `node -e`, `npm install left-pad@1.3.0`, `require`                                                   | works                                                                                                     |
| Python 3.13.18                       | yes    | `python -c` (ssl, sqlite3, ctypes, lzma), `python -m venv .venv`, `pip --version`, `pip install six` | works                                                                                                     |
| Rust 1.99.1, gnu target              | yes    | `cargo build` with `itoa`                                                                            | crate fetched and compiled, then ``error: linker `cc` not found``                                         |
| Rust, gnu target, `linker=rust-lld`  | yes    | same                                                                                                 | `rust-lld: error: unable to find library -lgcc_s`, `-lutil`, `-lrt` (no crt files and no glibc dev files) |
| Rust, musl target, `linker=rust-lld` | yes    | `cargo build --target x86_64-unknown-linux-musl` with `itoa`                                         | works; the binary is statically linked and runs                                                           |
| Rust, musl, with `serde` derive      | yes    | same                                                                                                 | fails: build scripts and proc-macros are built for the **host** (gnu) target and hit the same link error  |
| Rust + `gcc libc6-dev`               | yes    | default `cargo build` with `serde` derive                                                            | works (3.8 s)                                                                                             |

- `ldd` over every toolchain binary on the image: only Node lacks a library. It has
  `libatomic.so.1 => not found`; Rust uses the image's `libz.so.1` and Node its `libstdc++.so.6`.
  Go and Python need nothing.
- What `rustc` needs on `x86_64-unknown-linux-gnu`: a `cc` driver, plus glibc's `crt1.o`, `crti.o`
  and `libc.so` linker script, and `libgcc_s.so`. That means `gcc` and `libc6-dev`. The bundled
  `rust-lld` (`lib/rustlib/x86_64-unknown-linux-gnu/bin/`) is a linker, not a libc, so it cannot
  replace them.
- The cheapest answer that is honest is a C toolchain in the image: `gcc` and `libc6-dev` take the
  image from 527 MB to 831 MB (`toolchains/Dockerfile.cc`). The musl-plus-`rust-lld` path builds only
  projects with no build scripts and no proc-macros, and most real projects have one (serde, tokio,
  anything using the `cc` crate).
- A C toolchain also changes Go: with `gcc` present, `go env CGO_ENABLED` is `1`.
- The same C toolchain would serve cgo, `node-gyp` native modules and Python sdists with required C
  extensions. MarkupSafe's sdist built without it only because its C speedups are optional.
- Zig as a catalog C toolchain (`zig cc`) is an option this spike did not run. Its only build is
  `.tar.xz` (ziglang.org `download/index.json`: `zig-x86_64-linux-0.17.1.tar.xz`, sha256 in
  `shasum`), and the image has no `xz`.
- Rust was installed from the combined standalone installer by copying three component folders
  (`rustc`, `cargo`, `rust-std-x86_64-unknown-linux-gnu`) into one prefix, minus each component's
  `manifest.in`. Its `install.sh` was never run. `rustc` found its sysroot from its own path, and the
  musl `rust-std` merged in the same way.

## 2. Where the cache lives

- A named compose volume works. Docker creates it empty; mounted over a folder the image creates
  and gives to `bun` (`toolchains/Dockerfile.spike`, the same pattern as `/workspaces` and
  `/worktrees` in the Dockerfile), it starts `drwxr-xr-x bun bun`. Mounted where the image has no
  folder, it starts `root root` and `bun` cannot write to it (`touch: Permission denied`). The
  Dockerfile must create `/toolchains` and `chown` it.
- The volume is ext4 `rw,relatime` with no `noexec`. A script written there ran, and every toolchain
  binary ran from it.
- `--ro-bind /toolchains/<name>/<version> /toolchains/<name>/<version>` works, including a path with
  `+` in it (`3.13.18+20261026`). bwrap creates the parent folders in the sandbox's root, and a write
  into the bound folder fails with `Read-only file system`.
- Install folders made with `mkdtempSync` and then renamed keep mode `0700`. That is harmless here,
  since the hub and the agent are both `bun`, but the install should `chmod 0755` the root.
- A toolchain run **outside** the sandbox writes into the cache. Running the cached `python3` from
  the hub container added 27 `__pycache__/*.pyc` files to the install. The hub should never run a
  toolchain unconfined, and making the install read-only once it is verified (`chmod -R a-w`) keeps
  it unchanged either way. Inside the sandbox the bind is read-only already.
- Other places are worse: `/app` is the hub's source tree, a sandbox may never see it, and it is a
  bind mount of the host checkout; the image is one version for every project; `/tmp` is per-launch.

## 3. Checksums and version lookup, from live fetches

| vendor                           | version list / lookup                                                                                                                                                                                                                                                                  | checksum                                                                                                                                              | same origin as the tarball                                                                              | signature                                                                                                                                                                                                                                                                 |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Go                               | `https://go.dev/dl/?mode=json` (supported releases); `?mode=json&include=all` (369 entries, back to go1.9.2rc2). Each entry: `{version, stable, files: [{filename, os, arch, version, sha256, size, kind}]}`; pick `os=linux`, `arch=amd64`, `kind=archive`                            | `sha256` in that JSON                                                                                                                                 | no: JSON from go.dev, the tarball redirects (302) to `https://dl.google.com/go/<file>`. Both are Google | none on the tarball. The Go checksum database has the same toolchain as a module (`https://sum.golang.org/lookup/golang.org/toolchain@v0.0.1-go1.27.3.linux-amd64` answered 200 with an `h1:` hash, which is a hash of a zip, not of the tarball), so it is not a drop-in |
| Node                             | `https://nodejs.org/dist/index.json`: `[{version, lts: false \| "<codename>", files: [...]}]`, newest first; a version exists when its entry exists and `files` has `linux-x64`                                                                                                        | `https://nodejs.org/dist/v<ver>/SHASUMS256.txt`: lines of `<64 hex>  <filename>`                                                                      | yes                                                                                                     | `SHASUMS256.txt.asc` (clearsigned) and `SHASUMS256.txt.sig` (detached), signed with the release keys (nodejs/release-keys). Practical only with an OpenPGP library or `gpg`, neither of which the image has                                                               |
| Rust                             | `https://static.rust-lang.org/dist/channel-rust-stable.toml` (943 KB TOML; `[pkg.rust] version = "1.99.1 (58cf8f9c3 2026-10-13)"`); one version: `channel-rust-<ver>.toml` (1.80.0: 200, 1.999.0: 404). The manifest also holds a `url` and `hash` per package and target              | `https://static.rust-lang.org/dist/<file>.sha256`: `<64 hex>  <filename>\n`; the same hash is in the channel manifest                                 | yes                                                                                                     | `<file>.asc` beside every tarball and `channel-rust-stable.toml.asc`: detached OpenPGP, the same practicality as Node's                                                                                                                                                   |
| Python (python-build-standalone) | GitHub API: `https://api.github.com/repos/astral-sh/python-build-standalone/releases/latest` and `.../releases/tags/<YYYYMMDD>` (991 assets). An asset is named `cpython-<py>+<tag>-x86_64-unknown-linux-gnu-install_only.tar.gz`; a version is the pair (Python version, release tag) | `SHA256SUMS` asset (`<64 hex>  <asset name>`); no per-file `.sha256` any more. The API also gives each asset a `digest: "sha256:..."`, and it matched | yes: both are GitHub release assets, served from `release-assets.githubusercontent.com`                 | none. Unauthenticated API: 60 requests an hour per IP (`/rate_limit`)                                                                                                                                                                                                     |

- All four checksums prove integrity only: whoever can change the tarball on that host can change
  the checksum beside it. Go's JSON sits on a different Google host, which only spreads that trust
  across two Google hosts.
- Authenticity would need OpenPGP verification for Node and Rust. Each vendor publishes the keys,
  but it means a pinned key per vendor plus a library or binary the image lacks. Python has nothing
  to verify against.
- Pinning the sha256 per catalog version in code, the way Services pins image digests, gives
  trust-on-first-use without signatures. The owner's "add version" in Settings would then record
  the hash it verified.

## 4. The download path

- The hub container reaches the internet directly through Docker's NAT on the compose default
  network (`nameserver 127.0.0.11`, no proxy variables). A plain Bun `fetch` reached every vendor,
  redirects included (go.dev to dl.google.com, github.com to `release-assets.githubusercontent.com`).
- Speeds: Go 70.6 MB in 1.6 s, Node 62.9 MB in 0.9 s, Python 76.9 MB in 1.4 s, Rust's combined
  installer 397.1 MB in 7.3 s.
- The egress proxy cannot carry the hub's downloads. It is per-launch: unix sockets in one
  launch's scratch folder, served for a sandboxed process, with no standing listener the hub could
  use, and Bun's `fetch` has no option for "CONNECT over this unix socket".
- Recommendation: the hub fetches directly, outside the sandbox, with each definition naming its
  exact hosts and the redirect hosts it allows. HTTPS only, a size cap from the vendor's listed
  `size` where it has one, and a timeout. Stream to disk while hashing (as `toolchains/install.ts`
  does) and never read the archive before the hash matches.

## 5. Per-launch HOME and build caches

Package managers inside the sandbox reached their hosts through the egress proxy with no
configuration beyond the relay's `HTTPS_PROXY`:

- Go: `proxy.golang.org`, `sum.golang.org`
- npm: `registry.npmjs.org`
- pip: `pypi.org`, `files.pythonhosted.org`
- cargo: `index.crates.io`, `static.crates.io`
- Python's `urllib`: `pypi.org` (status 200)

| toolchain | cache with a fresh HOME                                           | cold (fresh HOME)                                                                     | warm (cache in project folder)  | fix                                                                                                  |
| --------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Go        | `~/go/pkg/mod`, `~/.cache/go-build` (57 MB after one small build) | `go build` 3.4–3.7 s: the module is downloaded again and the standard library rebuilt | 36 ms                           | `GOPATH`, `GOCACHE` (or `GOMODCACHE`) in a persistent folder, **plus `GOFLAGS=-modcacherw`** (below) |
| npm       | `~/.npm`                                                          | `npm ci` 490 ms                                                                       | 476 ms, then 307 ms `--offline` | `npm_config_cache`                                                                                   |
| pip       | `~/.cache/pip`                                                    | `pip install six` 1.3 s                                                               | 0.67 s                          | `PIP_CACHE_DIR`; a `venv` itself takes 2.4 s each time and lives in the project                      |
| cargo     | `~/.cargo` (registry index and crates)                            | 505–558 ms, re-downloading the index and the crate                                    | 159 ms, and `--offline` works   | `CARGO_HOME`; `target/` is in the project already                                                    |

What breaks, beyond speed:

- **Go's module cache leaks the launch's scratch folder.** Go makes `pkg/mod` read-only
  (`dr-xr-xr-x`), `dropScratch`'s `rmSync` fails with `EACCES`, and the hub logs
  `Removing agent scratch /tmp/agent-... failed`. The folder stays in the hub container's `/tmp`
  with whatever `rmSync` could not remove, which here was the module cache. With
  `GOFLAGS=-modcacherw` the same run cleaned up.
- The same happens without any toolchain. An agent that runs
  `mkdir -p $HOME/a/b && touch $HOME/a/b/f && chmod 555 $HOME/a/b` leaks its scratch folder
  (reproduced). That is a repo defect, below.
- A module cache moved into a worktree without `-modcacherw` would make that worktree hard to delete
  in the same way.
- `GOTOOLCHAIN=auto`, Go's default, tries to download a newer Go itself through the proxy when
  `go.mod` asks for one (`go: downloading go1.28.0 (linux/amd64)`). Set `GOTOOLCHAIN=local` so the
  versions in Settings are the only ones that run.
- `npm install -g` fails, because the prefix is the read-only toolchain folder. With
  `npm_config_prefix` set to a writable folder (and that folder's `bin` on PATH) it works.
- Node's own `fetch` fails inside (`EAI_AGAIN`: there is no DNS in the sandbox) unless
  `NODE_USE_ENV_PROXY=1` is set; then it answered 200. Every package manager tested honours
  `HTTPS_PROXY` already.
- A Python `venv` links its interpreter to the absolute toolchain path
  (`.venv/bin/python3 -> /toolchains/python/3.13.18+20261026/bin/python3`). That makes the bind path
  a contract: a version folder must keep its path while any project uses it, and removing a version
  breaks every venv built on it.

On "the project folder is the only writable persistent path": a cache inside the worktree works.
It would show in `git status`, though, since the agent cannot write the repository's exclude file,
and each worktree would rebuild its own. A per-project cache folder on a hub volume, bound read-write
at a fixed path with the variables above pointing into it, keeps it out of the tree and shares it
across the project's sessions. That is a new writable bind and a decision for the plan. All four
tools lock their caches for concurrent use. The folder would be shared writable state between one
project's sessions only.

## 6. Size, time and a safe unpack

| toolchain                                         | download (.tar.gz)                  | unpacked                                                  | GNU tar unpack               |
| ------------------------------------------------- | ----------------------------------- | --------------------------------------------------------- | ---------------------------- |
| Go 1.27.3                                         | 70.6 MB                             | 233 MB, 15,657 files                                      | 1.3 s (`Bun.Archive`: 0.6 s) |
| Node 26.13.0                                      | 62.9 MB                             | 215 MB                                                    | 1.1 s                        |
| Python 3.13.18                                    | 76.9 MB                             | 252 MB, 1,048 symlinks                                    | 1.8 s                        |
| Rust 1.99.1 combined installer                    | 397.1 MB                            | 1.7 GB in all, of which rustc + cargo + rust-std = 592 MB | 8.2 s, then 0.13 s to merge  |
| Rust per-component (`rustc`, `cargo`, `rust-std`) | 141.4 + 14.5 + 50.4 = 206 MB (HEAD) | about 592 MB                                              | not run                      |
| rust-std musl                                     | 69.9 MB                             | 225 MB                                                    | 1.1 s                        |

The image has GNU `tar` 1.35 and `gzip`. It has no `xz`, `zstd`, `bzip2` or `unzip`. Every
toolchain above ships a `.tar.gz` (Node and Rust also ship `.tar.xz`), so `tar -xzf` is enough. Bun
1.4.4 also has `Bun.Archive` (`new Bun.Archive(bytes).extract(dir)`) and `node:zlib`'s zstd. Rust
should be fetched per component: about half the download, and none of the 1.7 GB staging the
combined installer needs.

A hostile tarball (`toolchains/evil-tar.py`) was unpacked with GNU tar and
`--no-same-owner --no-same-permissions --no-overwrite-dir --delay-directory-restore` into an empty
staging folder:

- **Refused, loudly (exit 2):**
  - `top/../../dotdot.txt`: `Member name contains '..'`
  - a file written through a symlink to `/tmp/evil-dir`: `Not a directory`
  - a hardlink to `/etc/hostname`: `Cannot hard link`
- **Rewritten:** `/tmp/evil-abs.txt` had its leading `/` stripped and landed inside the staging
  folder.
- **Stripped:** setuid and setgid bits (`4755` and `2755` became `755`), and world-writable `777`
  became `755` (umask `022`).
- **Still landed inside the staging folder, and a validator must refuse them:**
  - symlinks pointing out (`out -> /tmp/evil-dir`, `rel -> ../../..`)
  - a fifo
  - a character device `0,0`. The kernel lets an unprivileged user create the 0:0 whiteout device;
    a real device number would fail.

`Bun.Archive` on the same tarball kept everything inside the target too, but silently: it returned
a count of 13 with no error, put `dotdot.txt` and `tmp/evil-abs.txt` inside, dropped both symlinks,
the hardlink, the fifo and the device, and turned the path through the dropped symlink into a real
folder. Its `files()` lists regular files only, with their raw names and no modes or links, so it
cannot back a check before extraction. It does keep internal relative symlinks (Python's 1,048 all
came through), and it extracted Python byte-for-byte the same as GNU tar. It needs the whole archive
in memory; Rust's combined installer is 397 MB.

What a safe unpack needs, and how each part was shown:

1. Verify the sha256 of the downloaded file before anything reads it as an archive (`install.ts`
   hashes while streaming to disk).
2. Extract with GNU tar, with the flags above, into a fresh staging folder on the cache volume
   (`/toolchains/.staging-*`). A non-zero exit refuses the install; this is the loud refusal
   `Bun.Archive` lacks.
3. Walk the staged tree (`toolchains/audit-tree.ts`) and refuse anything that is not a file, a
   folder or a symlink; any setuid, setgid or world-writable mode; and any symlink that is absolute
   or resolves outside the root. All four real toolchains pass with zero refusals, so this costs
   no compatibility: Go has 0 symlinks, Node 2, Python 1,048 (all relative and internal), and Rust 0. The walk took 1–41 ms.
4. Make the tree read-only and `chmod 0755` the root, then `rename` it into
   `/toolchains/<name>/<version>`. That rename is atomic because the staging folder is on the same
   volume.
5. Lock per (name, version) so two first uses cannot install at once, and sweep `.staging-*` at
   startup for installs a crash interrupted.

Setuid would be moot inside the sandbox anyway, since it runs with `--cap-drop ALL` in a user
namespace. The walk still refuses it, because the hub container sees the cache unconfined.

## Design consequences

Against the parked entry's direction:

- **"The sandbox mounts the chosen folders read-only and puts them on PATH" holds for Go and
  Python, not for all four.** Node needs `libatomic1` in the image. Rust needs `gcc` and
  `libc6-dev` (+304 MB) for any real build. The image therefore carries a small fixed C runtime and
  linker layer for the catalog. The plan has to decide that, or put a C toolchain in the catalog
  (Zig, which needs an `xz` decoder), or limit Rust to musl targets with no build scripts or
  proc-macros, which rules out most real projects.
- **"Installs go through the egress proxy over HTTPS" is true for the agent's package installs and
  false for the toolchain downloads.** npm, pip, cargo and Go modules all worked through the proxy.
  The hub's downloads cannot use it, because the proxy is per-launch, so the hub fetches directly
  with a per-definition host allowlist.
- **"Build output and the cargo registry stay in the project folder or a per-project cache" needs
  the environment named.**
  - The definitions must set `GOPATH`, `GOCACHE`, `GOFLAGS=-modcacherw`, `GOTOOLCHAIN=local`,
    `CARGO_HOME`, `npm_config_cache`, `npm_config_prefix` (with its `bin` on PATH), `PIP_CACHE_DIR`
    and `NODE_USE_ENV_PROXY=1`.
  - The agent's environment is an allowlist (`server/modules/claude/settings.ts`), so the
    definitions have to add to it.
  - Today's PATH ends in `/usr/local/bun-node-fallback-bin`, so the toolchain bins must come first
    for `node` to be the real one.
- **The bind path is a contract.** A venv, and any absolute path a build writes, records
  `/toolchains/<name>/<version>`. A version stays at its path while any project still allows it, and
  removing one from Settings breaks what was built on it, which the page should say.
- **A Python version is two parts**, the CPython version and the python-build-standalone release
  tag. Settings needs both, and the lookup goes through a GitHub API limited to 60 calls an hour
  unauthenticated.
- **Rust is fetched as components** (`rustc`, `cargo`, `rust-std-<target>`), each with its own
  `.sha256`, and merged by copying. `install.sh` is never run.

Not named in the entry:

- **The Dockerfile must create `/toolchains` owned by `bun`**, or the volume starts root-owned and
  unwritable.
- **Checksums are integrity, not authenticity.** For a hub that runs what it downloads, pin the
  verified hash per version, so a version is trusted on the owner's first add and never re-fetched
  against a newer checksum. OpenPGP for Node and Rust is a choice for the plan.
- **The hub must never run a cached toolchain outside the sandbox** (a version probe included):
  doing so writes `__pycache__` into the cache. A probe runs inside a no-network sandbox, the way
  `confinedGit` does.

## Repository defects found (not fixed)

- `server/modules/sandbox/bwrap.ts:181-187` `dropScratch`: `rmSync(scratch, { recursive: true,
force: true })` cannot remove a folder the agent made read-only, and it only logs. Every Go launch
  leaks its module cache this way, and any agent can leak its scratch on purpose with `chmod 555`.
  The leak sits in the hub container's `/tmp` with nothing sweeping it. Five leaked folders were
  left by this spike's runs before cleanup.
- `server/modules/sandbox/relay.ts:126` `closeSync(TOKEN_FD)`: the relay closes descriptor 3 whether
  or not its caller opened it. A spawn of `sandboxArgs` without a fourth stdio entry left Bun's own
  descriptor 3 closed, and after the command exited the relay spun at 100% CPU (`State: R`) and never
  exited. Both callers today (`confine.ts:212`, `server/test/sandbox-egress.test.ts:232`) pass a pipe
  there, so this bites only the next caller. A Toolchains version probe or install check run through
  `sandboxArgs` would be that caller.

## Spike files

All in `.claude/spikes/toolchains/`, none of them product code:

- `Dockerfile.spike`, `Dockerfile.libatomic`, `Dockerfile.cc`: throwaway images
- `compose.spike.yml`: an override adding the cache volume
- `fetch-meta.ts`: the vendor metadata probe
- `install.ts`: download, verify and unpack
- `sandbox-run.ts`: the sandbox harness
- `evil-tar.py`: the hostile tarball
- `audit-tree.ts`: the post-unpack walk

## Cleanup

- Removed the spike containers (`tc-spike`, `tc-spike-atomic`, `tc-spike-cc`) and ran
  `docker compose down` for `toolchains-bbe2cf67`. Its four ordinary volumes (`postgres_data`,
  `projects_data`, `services_sock`, `worktrees_data`), created by this spike's first `run`, were
  kept as `down` keeps them. They hold no spike data.
- Removed the two spike volumes (`toolchains-bbe2cf67_toolchains_cache` and
  `toolchains-bbe2cf67_toolchains_rootowned`), which held every download and install, and the
  three throwaway images.
- Deleted the spike projects under `/worktrees/spike` and the leaked `/tmp/agent-*` folders.
- Downloads lived only in the containers' `/tmp/tc-dl-*` and on the spike volume. None reached the
  host or the session scratchpad.
