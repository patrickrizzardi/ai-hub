import { pinnedRow, sha256 } from '../definition';
import type { Archive, ToolchainDefinition } from '../definition';

// cspell:words llvm clang opt-18 tinfo libtinfo llvmorg Yinz libLLVM Polly ubuntu rtti

/*
 * LLVM 18, the official Linux x86_64 build from github.com/llvm/llvm-project's releases
 * (`clang+llvm-<version>-x86_64-linux-gnu-ubuntu-18.04.tar.xz`, one top folder, about 1.0 GB
 * downloaded and 7.5 GB unpacked): clang, `opt`, `llc`, lld, `llvm-config` and the static LLVM
 * libraries and headers a Rust crate such as `llvm-sys` links. Chief's reason: Yinz builds against
 * llvm-sys 181.x, which wants LLVM 18's development files, clang and `llvm-config`.
 *
 * LLVM publishes no checksum the hub can use for this archive: the release lists a `.sig` for the
 * source tarballs only, GitHub's asset digest is null for it, and there is no .sha256. So the row
 * pins the archive's sha256 and length, as computed from the download (Blender's and Inkscape's
 * way); it proves the download is the file that was compared when the row was added. A version is
 * installable when RELEASES has a row for it, and only 18.1.x: LLVM_SYS_181_PREFIX below names
 * LLVM 18.1 for llvm-sys.
 *
 * The archive's size is held under install.ts MAX_ARCHIVE_BYTES (1 GiB) only by the row's own
 * `bytes`, which is the cap for an archive that lists one: LLVM 18.1.8 is 1,044,930,068 of
 * 1,073,741,824. Its 7.2 ratio of unpacked to downloaded is under UNPACK_LIMITS' 10.
 *
 * `clang-18` is a real file of the archive (`clang` links to it), so it is not an alias here: an
 * alias is made before the archive and the merge would refuse the collision. `opt-18` is the one
 * program alias, a link to `opt`, since the release names only the plain `opt`.
 *
 * The binaries link `libtinfo.so.5` (built on Ubuntu 18.04), which the image lacks (it has
 * `libtinfo.so.6`); the definition cannot set LD_LIBRARY_PATH, and no image layer is added here, so
 * that is a need of the image (docs/toolchains.md, "LLVM").
 */

// 7.5 GB through xz and tar took 80 to 100 s of CPU, and 5 to 6.5 minutes on a loaded host, against
// the default 2 minutes: ten minutes, the same eight-times-the-measured-CPU reading as the default
const UNPACK_MS = 10 * 60_000;

export interface Release {
  // the archive's file name in the release, which names its Ubuntu build
  file: string;
  // its sha256 and length, as computed from the download
  sha256: string;
  bytes: number;
}

export const RELEASES: Readonly<Record<string, Release>> = {
  // 18.1.8 (2024-06-18), the newest 18.1.x with a Linux x86_64 clang+llvm archive; the sha256 is
  // computed from the download, since the release publishes none for it
  '18.1.8': {
    file: 'clang+llvm-18.1.8-x86_64-linux-gnu-ubuntu-18.04.tar.xz',
    sha256: '54ec30358afcc9fb8aa74307db3046f5187f9fb89fb37064cdde906e062ebf36',
    bytes: 1_044_930_068,
  },
};

export interface Hosts {
  // https://github.com
  site: string;
  // https://release-assets.githubusercontent.com, where a release download ends
  assets: string;
}

export const createLlvmDefinition = ({
  hosts,
  releases = RELEASES,
}: {
  hosts: Hosts;
  // a test's own rows, with the checksum of what its fake vendor serves
  releases?: Readonly<Record<string, Release>>;
}): ToolchainDefinition => {
  const archiveAt = (version: string): string => {
    const { file } = pinnedRow(releases, 'LLVM', version);
    return `${hosts.site}/llvm/llvm-project/releases/download/llvmorg-${version}/${encodeURIComponent(file)}`;
  };
  return {
    name: 'llvm',
    label: 'LLVM',
    vendor: 'llvm/llvm-project on GitHub',
    origins: [...new Set([hosts.site, hosts.assets].map((host) => new URL(host).origin))],
    versionPattern: /^18\.1\.[0-9]+$/,
    versionSource: {
      url: archiveAt,
      method: 'HEAD',
      listed: () => [],
      carried: (version) => Object.hasOwn(releases, version),
    },
    // nothing to read from the vendor: the row is the whole release
    // oxlint-disable-next-line typescript/promise-function-async -- a throw must become a rejection
    release: (version): Promise<Array<Archive>> =>
      new Promise((resolve) => {
        const row = pinnedRow(releases, 'LLVM', version);
        resolve([
          {
            url: archiveAt(version),
            checksum: sha256(row.sha256),
            bytes: row.bytes,
            unpackMs: UNPACK_MS,
            kind: 'tar.xz',
            strip: 1,
            member: null,
            into: '',
            drop: [],
          },
        ]);
      }),
    aliases: [{ path: 'bin/opt-18', target: 'bin/opt' }],
    binDirs: ['bin'],
    versionedPrograms: [
      { name: 'clang', path: 'bin/clang' },
      { name: 'opt', path: 'bin/opt' },
      { name: 'llvm-config', path: 'bin/llvm-config' },
    ],
    // llvm-sys 181 reads the install's root from LLVM_SYS_181_PREFIX to find bin/llvm-config
    environment: ({ install }) => ({ env: { LLVM_SYS_181_PREFIX: install }, path: [] }),
    cacheHolds: null,
    launchNote:
      "It is the official LLVM 18.1 release, unpacked: `clang`, `clang-18`, `clang++`, `opt` and `opt-18`, `llc`, `lld`, `llvm-config` and the other LLVM tools in bin, and the static LLVM libraries and headers a build links. `LLVM_SYS_181_PREFIX` is set to the install's root, which is what the Rust `llvm-sys` 181 crate reads to find `bin/llvm-config`; a build that wants another prefix variable or `llvm-config` name must set it itself. The libraries are static (`llvm-config --shared-mode` says static, and there is no libLLVM-18.so).",
  };
};

export const llvm = createLlvmDefinition({
  hosts: {
    site: 'https://github.com',
    assets: 'https://release-assets.githubusercontent.com',
  },
});
