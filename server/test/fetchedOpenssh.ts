import { createHash } from 'node:crypto';
import { chmodSync, existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

const SNAPSHOT_POOL_URL = 'https://snapshot.debian.org/archive/debian/20261201T000000Z/pool/main';
const OPENSSH_VERSION = '10.0p1-7+deb13u4';

export interface PinnedDebianPackage {
  poolPath: string;
  sha256: string;
}

const PINNED_PACKAGES: ReadonlyArray<PinnedDebianPackage> = [
  {
    poolPath: `o/openssh/openssh-client_${OPENSSH_VERSION}_amd64.deb`,
    sha256: '8fff343654f86c3b3266f94cd338c7b4da2e386da029327815118ea00bce03b9',
  },
  {
    poolPath: `o/openssh/openssh-server_${OPENSSH_VERSION}_amd64.deb`,
    sha256: 'b4a02524fd2be375624d917ee8102a16567e9e8dd786b41c35e22360cdd37f9d',
  },
  {
    poolPath: 't/tcp-wrappers/libwrap0_7.6.q-36_amd64.deb',
    sha256: 'cde12afa15d6b1556c5e0564d22edf3b99e6b8fa94c59ccd8b8eebbb62dc19ec',
  },
  {
    poolPath: 'w/wtmpdb/libwtmpdb0_0.73.0-3+deb13u1_amd64.deb',
    sha256: '8d6bc1c961d734da58b2d4c35b0a3cd6ad2fe81655bd982c655a97c2255b1c9b',
  },
];

const CACHE_PARENT_FOLDER = join(import.meta.dir, '..', '..', '.cache');
const FETCHED_FOLDER = join(CACHE_PARENT_FOLDER, `openssh-${OPENSSH_VERSION}`);

const PROGRAMS_BY_UNPACKED_FOLDER: ReadonlyArray<{
  unpackedFolder: string;
  programs: ReadonlyArray<string>;
}> = [
  {
    unpackedFolder: 'usr/bin',
    programs: ['ssh', 'ssh-agent', 'ssh-add', 'ssh-keygen', 'ssh-keyscan', 'scp', 'sftp'],
  },
  { unpackedFolder: 'usr/sbin', programs: ['sshd'] },
  { unpackedFolder: 'usr/lib/openssh', programs: ['sshd-session', 'sshd-auth'] },
];

export interface FetchedOpenssh {
  binFolder: string;
  libraryFolder: string;
}

const fetchedLocations = (): FetchedOpenssh => ({
  binFolder: join(FETCHED_FOLDER, 'bin'),
  libraryFolder: join(FETCHED_FOLDER, 'lib'),
});

export const downloadPackage = async (
  pinned: PinnedDebianPackage,
  intoFolder: string,
): Promise<string> => {
  const url = `${SNAPSHOT_POOL_URL}/${pinned.poolPath}`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`fetching ${url} answered ${response.status} ${response.statusText}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== pinned.sha256) {
    throw new Error(
      `${url} has sha256 ${sha256}, not the pinned ${pinned.sha256}: refusing to unpack it`,
    );
  }
  const debFile = join(intoFolder, pinned.poolPath.split('/').at(-1) ?? 'package.deb');
  await Bun.write(debFile, bytes);
  return debFile;
};

const unpackPackage = async (debFile: string, intoFolder: string): Promise<void> => {
  const child = Bun.spawn(['dpkg-deb', '-x', debFile, intoFolder], {
    stdout: 'ignore',
    stderr: 'pipe',
    stdin: 'ignore',
  });
  const [stderr, exitCode] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  if (exitCode !== 0) throw new Error(`dpkg-deb -x ${debFile} failed (${exitCode}): ${stderr}`);
};

const build = async (): Promise<void> => {
  await mkdir(CACHE_PARENT_FOLDER, { recursive: true });
  const building = await mkdtemp(join(CACHE_PARENT_FOLDER, 'openssh-building-'));
  try {
    const downloads = join(building, 'downloads');
    const unpacked = join(building, 'unpacked');
    await mkdir(downloads);
    await mkdir(unpacked);
    const debFiles = await Promise.all(
      PINNED_PACKAGES.map(async (pinned) => downloadPackage(pinned, downloads)),
    );
    for (const debFile of debFiles) await unpackPackage(debFile, unpacked);

    const binFolder = join(building, 'bin');
    const libraryFolder = join(building, 'lib');
    await mkdir(binFolder);
    await mkdir(libraryFolder);
    for (const { unpackedFolder, programs } of PROGRAMS_BY_UNPACKED_FOLDER) {
      for (const program of programs) {
        const destination = join(binFolder, program);
        await copyFile(join(unpacked, unpackedFolder, program), destination);
        chmodSync(destination, 0o755);
      }
    }
    const libraryUnpackedFolder = join(unpacked, 'usr/lib/x86_64-linux-gnu');
    for (const library of await readdir(libraryUnpackedFolder)) {
      await copyFile(join(libraryUnpackedFolder, library), join(libraryFolder, library));
    }
    await rm(downloads, { recursive: true });
    await rm(unpacked, { recursive: true });
    await rename(building, FETCHED_FOLDER).catch((error: unknown) => {
      if (!existsSync(FETCHED_FOLDER)) throw error;
    });
  } finally {
    await rm(building, { recursive: true, force: true });
  }
};

const fetchOnce = async (): Promise<FetchedOpenssh> => {
  if (!existsSync(FETCHED_FOLDER)) await build();
  return fetchedLocations();
};

let fetched: Promise<FetchedOpenssh> | null = null;

export const fetchedOpenssh = async (): Promise<FetchedOpenssh> => {
  fetched ??= fetchOnce();
  return fetched;
};
