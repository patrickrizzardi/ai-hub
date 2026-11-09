import { join } from 'node:path';
import { checksumIn, sha256 } from '../definition';
import type { Archive, ToolchainDefinition } from '../definition';

// cspell:words libc rustc rustup

/*
 * Rust, from static.rust-lang.org, fetched per component and never through rustup or the
 * installer's install.sh: rustc, cargo and the standard library for the host target
 * (rust-std-x86_64-unknown-linux-gnu), about 206 MB in all where the combined installer is 397 MB.
 * Each component's .tar.gz has `<component>-<version>-x86_64-unknown-linux-gnu/` at the top, with
 * the component's own folder inside it (`rustc/`, `cargo/`, `rust-std-x86_64-unknown-linux-gnu/`)
 * holding bin, lib and share; only that folder is unpacked, its contents at the install's root, so
 * the three merge into one prefix and rustc finds its sysroot from its own path. The three share no
 * file but each component's manifest.in, which is dropped after each one (checked against 1.99.1 on
 * 2026-11-05). Every archive has a `.sha256` beside it, from the same host: integrity only; the
 * `.asc` signatures are not checked (.claude/spikes/toolchains-findings.md §3).
 *
 * A version is a numbered stable release, 1.99.1; a channel name (stable, beta, nightly) moves and
 * cannot be a folder. It exists when its channel manifest, channel-rust-<version>.toml, does: a
 * HEAD answers 200 or 404, so the 943 KB manifest is never read.
 *
 * A real `cargo build` on the gnu target links with the image's gcc and libc6-dev.
 *
 * In a launch: CARGO_HOME in the cache, so the registry index and the crates are not downloaded
 * again for every launch, with its bin (`cargo install`) on PATH. Build output (`target/`) is the
 * project's.
 */

const TARGET = 'x86_64-unknown-linux-gnu';

// the component's archive name and the folder inside it that is the component
const COMPONENTS: ReadonlyArray<{ archive: string; folder: string }> = [
  { archive: 'rustc', folder: 'rustc' },
  { archive: 'cargo', folder: 'cargo' },
  { archive: 'rust-std', folder: `rust-std-${TARGET}` },
];

export const createRustDefinition = ({
  dist,
}: {
  // where the archives and the channel manifests are: https://static.rust-lang.org/dist
  dist: string;
}): ToolchainDefinition => ({
  name: 'rust',
  label: 'Rust',
  vendor: 'static.rust-lang.org',
  origins: [new URL(dist).origin],
  versionPattern: /^[0-9]+\.[0-9]+\.[0-9]+$/,
  versionSource: {
    url: (version) => `${dist}/channel-rust-${version}.toml`,
    method: 'HEAD',
    listed: () => [],
  },
  release: async (version, get) =>
    Promise.all(
      COMPONENTS.map(async ({ archive, folder }): Promise<Archive> => {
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
    ),
  binDirs: ['bin'],
  versionedPrograms: [
    { name: 'rustc', path: 'bin/rustc' },
    { name: 'cargo', path: 'bin/cargo' },
  ],
  environment: ({ cache }) => {
    const cargoHome = join(cache, 'cargo');
    return { env: { CARGO_HOME: cargoHome }, path: [join(cargoHome, 'bin')] };
  },
  cacheHolds:
    'CARGO_HOME: the registry index, the downloaded crates, and what `cargo install` builds, whose bin folder is on PATH',
  launchNote:
    "Build output stays in the project's own target/. To build with a version other than the newest, name its rustc as well as its cargo: `RUSTC=rustc-<version> cargo-<version> build`.",
});

export const rust = createRustDefinition({ dist: 'https://static.rust-lang.org/dist' });
