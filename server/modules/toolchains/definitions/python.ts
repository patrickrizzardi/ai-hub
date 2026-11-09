import { join } from 'node:path';
import { checksumIn, fieldsOf, sha256 } from '../definition';
import type { ToolchainDefinition } from '../definition';

/*
 * Python, as python-build-standalone builds it: Astral's relocatable CPython builds, published as
 * GitHub releases of astral-sh/python-build-standalone. This is not python.org, which publishes no
 * build for Linux; it is the build uv installs. Each release is tagged by date (20261026) and holds
 * a build of several CPython versions; the one the catalog takes is
 * `cpython-<python>+<tag>-x86_64-unknown-linux-gnu-install_only.tar.gz`, one top folder `python/`,
 * with the release's SHA256SUMS beside it. Downloads come from github.com, which redirects to
 * release-assets.githubusercontent.com; the checksum comes from the same release, so it proves
 * integrity only, and nothing is signed (.claude/spikes/toolchains-findings.md §3).
 *
 * A version is the pair python-build-standalone names its archives by, the CPython version and the
 * release tag joined by `+`: 3.13.18+20261026. The same CPython version in another release is
 * another build and another folder.
 *
 * A version is looked up through GitHub's API, the release of its tag: one call answers for every
 * CPython version in that release. Unauthenticated, the API allows 60 calls an hour from the hub's
 * address, so versions.ts keeps the answer, and a refusal (403 or 429) is unverified, never "not
 * found". Installing does not use the API: the archive and SHA256SUMS have fixed addresses.
 *
 * A venv records the absolute path of the interpreter it was made from, so a venv in a project
 * breaks when its version is removed.
 *
 * In a launch: pip's cache in the cache folder. Packages go into a venv in the project; the install
 * is read-only.
 */

// cspell:words cpython venv

const VERSION = /^([0-9]+\.[0-9]+\.[0-9]+(?:(?:a|b|rc)[0-9]+)?)\+([0-9]{8})$/;

const ARCHIVE = /^cpython-(.+)\+([0-9]{8})-x86_64-unknown-linux-gnu-install_only\.tar\.gz$/;

const partsOf = (version: string): { python: string; tag: string } => {
  const [, python = '', tag = ''] = VERSION.exec(version) ?? [];
  return { python, tag };
};

export const createPythonDefinition = ({
  api,
  site,
  assets,
}: {
  // GitHub's API: https://api.github.com
  api: string;
  // where release downloads are: https://github.com
  site: string;
  // where a release download redirects to: https://release-assets.githubusercontent.com
  assets: string;
}): ToolchainDefinition => {
  const repository = 'astral-sh/python-build-standalone';
  return {
    name: 'python',
    label: 'Python',
    vendor: "python-build-standalone (Astral's builds on GitHub, not python.org)",
    origins: [new URL(api).origin, new URL(site).origin, new URL(assets).origin],
    versionPattern: VERSION,
    versionSource: {
      url: (version) => `${api}/repos/${repository}/releases/tags/${partsOf(version).tag}`,
      method: 'GET',
      listed: (body) => {
        const assetList = fieldsOf(body)?.['assets'];
        return (Array.isArray(assetList) ? assetList : []).flatMap((asset) => {
          const name = fieldsOf(asset)?.['name'];
          const [, python, tag] = typeof name === 'string' ? (ARCHIVE.exec(name) ?? []) : [];
          return python === undefined || tag === undefined ? [] : [`${python}+${tag}`];
        });
      },
    },
    release: async (version, get) => {
      const { python, tag } = partsOf(version);
      const folder = `${site}/${repository}/releases/download/${tag}`;
      const file = `cpython-${python}+${tag}-x86_64-unknown-linux-gnu-install_only.tar.gz`;
      const sums = await get.text(`${folder}/SHA256SUMS`);
      return [
        {
          url: `${folder}/${encodeURIComponent(file)}`,
          checksum: sha256(checksumIn(sums, file, `python-build-standalone ${tag}'s SHA256SUMS`)),
          bytes: null,
          kind: 'tar.gz',
          strip: 1,
          member: null,
          into: '',
          drop: [],
        },
      ];
    },
    binDirs: ['bin'],
    // python-build-standalone's own name for its interpreter; a venv links to it by this name too
    versionedPrograms: [{ name: 'python3', path: 'bin/python3' }],
    environment: ({ cache }) => ({ env: { PIP_CACHE_DIR: join(cache, 'pip') }, path: [] }),
    cacheHolds: "pip's download and wheel cache",
    launchNote:
      'Install packages into a venv in your project (`python3 -m venv .venv`): the install itself is read-only. A venv records the interpreter by its path, so it breaks if the owner removes that version.',
  };
};

export const python = createPythonDefinition({
  api: 'https://api.github.com',
  site: 'https://github.com',
  assets: 'https://release-assets.githubusercontent.com',
});
