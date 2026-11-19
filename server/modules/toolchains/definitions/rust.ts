import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { checksumIn, sha256 } from '../definition';
import type { Archive, ToolchainDefinition } from '../definition';

// cspell:words libc rustc rustup sccache musl clippy rustfmt librustc llvm Yinz

/*
 * Rust, from static.rust-lang.org, fetched per component and never through rustup or the
 * installer's install.sh: rustc, cargo, the standard library for the host target
 * (rust-std-x86_64-unknown-linux-gnu), clippy and rustfmt, about 216 MB in all where the combined
 * installer is 397 MB. Each component's .tar.gz has `<component>-<version>-x86_64-unknown-linux-gnu/`
 * at the top, with the component's own folder inside it (`rustc/`, `cargo/`,
 * `rust-std-x86_64-unknown-linux-gnu/`, `clippy-preview/`, `rustfmt-preview/`) holding bin, lib and
 * share; only that folder is unpacked, its contents at the install's root, so the five merge into
 * one prefix and rustc finds its sysroot from its own path (clippy-driver, rustfmt and cargo-fmt
 * find librustc_driver in the rustc component's lib the same way). The five share no file but each
 * component's manifest.in, which is dropped after each one (checked against 1.99.1 on 2026-11-18;
 * the first three on 2026-11-05). Every archive has a `.sha256` beside it, from the same host: integrity only; the
 * `.asc` signatures are not checked (.claude/spikes/toolchains-findings.md §3).
 *
 * A version is a numbered stable release, 1.99.1; a channel name (stable, beta, nightly) moves and
 * cannot be a folder. It exists when its channel manifest, channel-rust-<version>.toml, does: a
 * HEAD answers 200 or 404, so the 943 KB manifest is never read.
 *
 * A real `cargo build` on the gnu target links with the image's gcc and libc6-dev. A crate that
 * binds LLVM (llvm-sys 181, which Yinz builds against) finds the image's LLVM 18 (the Dockerfile's
 * llvm-18-dev layer) through LLVM_SYS_181_PREFIX. A Dockerfile ENV would not reach the agent: the
 * launch's environment is the SDK's `env` option, which holds only PATH and HOME of the hub's own
 * (claude/settings.ts cliEnv), so the variable is set here, with Rust.
 *
 * sccache, Mozilla's compiler cache, is carried inside this definition as a sixth archive, not as a
 * toolchain of its own: it is on only where Rust is, so it needs no pick, no version of its own to
 * choose and no Settings row, and the Rust install is the one thing a launch waits for. Its version is
 * pinned here (SCCACHE_VERSION); its release is the musl build (static, so it needs nothing of the
 * image) from github.com/mozilla/sccache, whose `.sha256` beside it holds the bare digest. An
 * install made before sccache, clippy or rustfmt was carried lacks their programs (`requires` below):
 * the installer adds the missing archives to it in place at the next launch, so an existing install
 * gains them with no step of the owner's. Until sccache is there, a launch sets neither
 * RUSTC_WRAPPER nor SCCACHE_DIR.
 *
 * In a launch: CARGO_HOME in the cache, so the registry index and the crates are not downloaded
 * again for every launch, with its bin (`cargo install`) on PATH. Build output (`target/`) is the
 * project's. With sccache: RUSTC_WRAPPER is the install's sccache and SCCACHE_DIR a folder of the
 * cache, which for a writable launch is the project's (/toolchains/.cache/<projectId>/rust), so
 * one compiler cache serves every worktree and session of the project and outlives each worktree.
 * CARGO_INCREMENTAL is left alone: sccache skips a crate cargo compiles incrementally (the workspace's
 * own) and caches the rest (the registry crates, the bulk of a fresh build); the workspace's own
 * crates did not hit across worktrees with it set to 0 either, since a path dependency's hash
 * holds its path, so setting it would only cost incremental rebuilds (measured with Rust 1.99.1 and
 * sccache 0.19.0: git log --grep=sccache).
 */

const TARGET = 'x86_64-unknown-linux-gnu';

// Where Debian's llvm-18-dev puts LLVM 18 (bin/llvm-config inside it): the folder llvm-sys 181 looks in
const LLVM_18_PREFIX = '/usr/lib/llvm-18';

// the component's archive name and the folder inside it that is the component
const COMPONENTS: ReadonlyArray<{ archive: string; folder: string }> = [
  { archive: 'rustc', folder: 'rustc' },
  { archive: 'cargo', folder: 'cargo' },
  { archive: 'rust-std', folder: `rust-std-${TARGET}` },
  { archive: 'clippy', folder: 'clippy-preview' },
  { archive: 'rustfmt', folder: 'rustfmt-preview' },
];

// The sccache release carried in every Rust install, a version of github.com/mozilla/sccache
export const SCCACHE_VERSION = '0.19.0';

const SCCACHE_TOP = `sccache-v${SCCACHE_VERSION}-x86_64-unknown-linux-musl`;

const BARE_DIGEST = /^[0-9a-f]{64}$/;

// The digest in sccache's `.sha256`, which holds the 64 hex digits alone, no file name.
const sccacheDigest = (sums: string, url: string): string => {
  const digest = sums.trim().toLowerCase();
  if (BARE_DIGEST.test(digest)) return digest;
  return checksumIn(sums, `${SCCACHE_TOP}.tar.gz`, `sccache ${SCCACHE_VERSION}'s ${url}.sha256`);
};

export const createRustDefinition = ({
  dist,
  site,
  assets,
}: {
  // where the archives and the channel manifests are: https://static.rust-lang.org/dist
  dist: string;
  // where sccache's release downloads are: https://github.com
  site: string;
  // where a release download redirects to: https://release-assets.githubusercontent.com
  assets: string;
}): ToolchainDefinition => ({
  name: 'rust',
  label: 'Rust',
  vendor: 'static.rust-lang.org',
  origins: [new URL(dist).origin, new URL(site).origin, new URL(assets).origin],
  versionPattern: /^[0-9]+\.[0-9]+\.[0-9]+$/,
  versionSource: {
    url: (version) => `${dist}/channel-rust-${version}.toml`,
    method: 'HEAD',
    listed: () => [],
  },
  release: async (version, get) => {
    const sccacheUrl = `${site}/mozilla/sccache/releases/download/v${SCCACHE_VERSION}/${SCCACHE_TOP}.tar.gz`;
    const sccache = async (): Promise<Archive> => ({
      url: sccacheUrl,
      checksum: sha256(sccacheDigest(await get.text(`${sccacheUrl}.sha256`), sccacheUrl)),
      bytes: null,
      kind: 'tar.gz',
      strip: 1,
      member: null,
      into: 'bin',
      drop: ['bin/LICENSE', 'bin/README.md'],
    });
    return Promise.all([
      ...COMPONENTS.map(async ({ archive, folder }): Promise<Archive> => {
        const top = `${archive}-${version}-${TARGET}`;
        const file = `${top}.tar.gz`;
        const url = `${dist}/${file}`;
        return {
          url,
          checksum: sha256(
            checksumIn(await get.text(`${url}.sha256`), file, `Rust ${version}'s ${file}`),
          ),
          bytes: null,
          kind: 'tar.gz',
          strip: 2,
          member: `${top}/${folder}`,
          into: '',
          drop: ['manifest.in'],
        };
      }),
      sccache(),
    ]);
  },
  requires: [
    'bin/sccache',
    'bin/cargo-clippy',
    'bin/clippy-driver',
    'bin/rustfmt',
    'bin/cargo-fmt',
  ],
  binDirs: ['bin'],
  versionedPrograms: [
    { name: 'rustc', path: 'bin/rustc' },
    { name: 'cargo', path: 'bin/cargo' },
  ],
  environment: ({ install, cache }) => {
    const cargoHome = join(cache, 'cargo');
    const sccache = join(install, 'bin', 'sccache');
    const withSccache = existsSync(sccache);
    return {
      env: {
        CARGO_HOME: cargoHome,
        LLVM_SYS_181_PREFIX: LLVM_18_PREFIX,
        ...(withSccache ? { RUSTC_WRAPPER: sccache, SCCACHE_DIR: join(cache, 'sccache') } : {}),
      },
      path: [join(cargoHome, 'bin')],
    };
  },
  cacheHolds:
    "CARGO_HOME: the registry index, the downloaded crates, and what `cargo install` builds, whose bin folder is on PATH; and sccache's compiler cache (SCCACHE_DIR), shared by every worktree and session of the project",
  launchNote:
    "clippy and rustfmt are installed: `cargo clippy`, `cargo fmt`. Build output stays in the project's own target/. cargo runs rustc through sccache (RUSTC_WRAPPER), whose cache is shared across the project's worktrees, so a fresh worktree's first build reuses the dependencies any of them compiled; `sccache --show-stats` shows the hits. If `sccache` is not on PATH, the hub could not add it to this Rust yet (a vendor that was down) and tries again at the next launch. To build with a version other than the newest, name its rustc as well as its cargo: `RUSTC=rustc-<version> cargo-<version> build`.",
});

export const rust = createRustDefinition({
  dist: 'https://static.rust-lang.org/dist',
  site: 'https://github.com',
  assets: 'https://release-assets.githubusercontent.com',
});
