import { join } from 'node:path';
import { fieldsOf, sha256 } from '../definition';
import type { Archive, ToolchainDefinition } from '../definition';
import { ToolchainsError } from '../errors';

// cspell:words GOCACHE GOFLAGS GOPATH GOTOOLCHAIN modcacherw

/*
 * Go, from go.dev. The every-release list (`/dl/?mode=json&include=all`, 2.26 MB, back to Go 1.9)
 * names each release's files with a sha256 and a length; the linux-amd64 archive is a .tar.gz with
 * one top folder, `go/`. Its download at go.dev answers 302 to dl.google.com, so both are origins.
 * The checksum comes from go.dev, the archive from dl.google.com: two Google hosts, integrity only
 * (.claude/spikes/toolchains-findings.md §3).
 *
 * A version is written as Go numbers it without its `go` prefix: 1.27.3, or 1.20 for a first
 * release before Go 1.21, or 1.28rc1.
 *
 * In a launch: GOPATH and GOCACHE in the cache (a fresh HOME would rebuild the standard library and
 * download every module each time), GOFLAGS=-modcacherw (Go makes its module cache read-only, and a
 * read-only folder in a launch's scratch or a worktree cannot be deleted), GOTOOLCHAIN=local (Go
 * would otherwise download a newer Go itself when a go.mod asks for one, so the version in Settings
 * would not be the one that runs).
 */

interface GoFile {
  filename: string;
  sha256: string;
  size: number;
}

const archiveOf = (release: unknown): { version: string; file: GoFile } | null => {
  const fields = fieldsOf(release);
  if (fields === null || typeof fields['version'] !== 'string') return null;
  const files = Array.isArray(fields['files']) ? fields['files'] : [];
  for (const entry of files) {
    const file = fieldsOf(entry);
    if (
      file?.['os'] === 'linux' &&
      file['arch'] === 'amd64' &&
      file['kind'] === 'archive' &&
      typeof file['filename'] === 'string' &&
      typeof file['sha256'] === 'string' &&
      typeof file['size'] === 'number'
    ) {
      return {
        version: fields['version'].replace(/^go/, ''),
        file: { filename: file['filename'], sha256: file['sha256'], size: file['size'] },
      };
    }
  }
  return null;
};

const releasesIn = (body: unknown): Array<{ version: string; file: GoFile }> =>
  (Array.isArray(body) ? body : []).flatMap((release) => {
    const found = archiveOf(release);
    return found === null ? [] : [found];
  });

export const createGoDefinition = ({
  site,
  downloads,
}: {
  // where the list and the downloads are: https://go.dev
  site: string;
  // where a download redirects to: https://dl.google.com
  downloads: string;
}): ToolchainDefinition => {
  const list = `${site}/dl/?mode=json&include=all`;
  return {
    name: 'go',
    label: 'Go',
    vendor: 'go.dev',
    origins: [new URL(site).origin, new URL(downloads).origin],
    versionPattern: /^[0-9]+\.[0-9]+(?:\.[0-9]+)?(?:(?:rc|beta)[0-9]+)?$/,
    versionSource: {
      url: () => list,
      method: 'GET',
      listed: (body) => releasesIn(body).map(({ version }) => version),
    },
    release: async (version, get): Promise<Array<Archive>> => {
      const found = releasesIn(await get.json(list)).find((entry) => entry.version === version);
      if (found === undefined) {
        throw new ToolchainsError(
          `go.dev lists no linux-amd64 archive for Go ${version}`,
          'notFound',
          'vendorFailed',
        );
      }
      return [
        {
          url: `${site}/dl/${encodeURIComponent(found.file.filename)}`,
          checksum: sha256(found.file.sha256),
          bytes: found.file.size,
          kind: 'tar.gz',
          strip: 1,
          member: null,
          into: '',
          drop: [],
        },
      ];
    },
    binDirs: ['bin'],
    versionedPrograms: [{ name: 'go', path: 'bin/go' }],
    environment: ({ cache }) => {
      const gopath = join(cache, 'gopath');
      return {
        env: {
          GOPATH: gopath,
          GOCACHE: join(cache, 'build'),
          GOFLAGS: '-modcacherw',
          GOTOOLCHAIN: 'local',
        },
        path: [join(gopath, 'bin')],
      };
    },
    cacheHolds:
      'GOPATH (the module cache, and what `go install` builds, whose bin folder is on PATH) and the build cache (GOCACHE)',
    launchNote:
      'GOTOOLCHAIN is local, so Go never downloads another Go itself: a go.mod that asks for a newer Go than these fails instead.',
  };
};

export const go = createGoDefinition({
  site: 'https://go.dev',
  downloads: 'https://dl.google.com',
});
