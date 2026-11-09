import { join } from 'node:path';
import { checksumIn, fieldsOf, sha256 } from '../definition';
import type { ToolchainDefinition } from '../definition';

/*
 * Node.js, from nodejs.org. The release list (`/dist/index.json`, newest first) names each release
 * as `v<version>` with the platforms it was built for; a version exists for the catalog when its
 * `files` has `linux-x64`. Each release folder has SHASUMS256.txt beside its archives; the
 * linux-x64 .tar.gz has one top folder, `node-v<version>-linux-x64/`. Both come from nodejs.org,
 * so the checksum proves integrity, not authenticity: the release keys' OpenPGP signatures
 * (SHASUMS256.txt.asc) are not checked (.claude/spikes/toolchains-findings.md §3).
 *
 * A version is written without its `v`: 26.13.0.
 *
 * This is the real Node. The image's own `node` is a Bun-backed shim, so the toolchain's bin goes
 * ahead of it on PATH (definition.ts launchEnvironment). Official Node needs libatomic1, which the
 * image carries for it.
 *
 * In a launch: npm's cache in the cache folder, and its global prefix there too (with its bin on
 * PATH), since the install is read-only and `npm install -g` would otherwise fail.
 * NODE_USE_ENV_PROXY=1 makes Node's own fetch use the sandbox's HTTPS_PROXY; without it there is
 * no DNS in the sandbox and every fetch fails with EAI_AGAIN.
 */

export const createNodeDefinition = ({
  dist,
}: {
  // the release folders' parent: https://nodejs.org/dist
  dist: string;
}): ToolchainDefinition => ({
  name: 'node',
  label: 'Node.js',
  vendor: 'nodejs.org',
  origins: [new URL(dist).origin],
  versionPattern: /^[0-9]+\.[0-9]+\.[0-9]+$/,
  versionSource: {
    url: () => `${dist}/index.json`,
    method: 'GET',
    listed: (body) =>
      (Array.isArray(body) ? body : []).flatMap((entry) => {
        const fields = fieldsOf(entry);
        const version = fields?.['version'];
        const files = fields?.['files'];
        return typeof version === 'string' && Array.isArray(files) && files.includes('linux-x64')
          ? [version.replace(/^v/, '')]
          : [];
      }),
  },
  release: async (version, get) => {
    const folder = `${dist}/v${version}`;
    const file = `node-v${version}-linux-x64.tar.gz`;
    const sums = await get.text(`${folder}/SHASUMS256.txt`);
    return [
      {
        url: `${folder}/${file}`,
        checksum: sha256(checksumIn(sums, file, `Node.js ${version}'s SHASUMS256.txt`)),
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
  versionedPrograms: [{ name: 'node', path: 'bin/node' }],
  environment: ({ cache }) => {
    const prefix = join(cache, 'npm-global');
    return {
      env: {
        npm_config_cache: join(cache, 'npm-cache'),
        npm_config_prefix: prefix,
        NODE_USE_ENV_PROXY: '1',
      },
      path: [join(prefix, 'bin')],
    };
  },
  cacheHolds:
    "npm's download cache, and what `npm install -g` installs, whose bin folder is on PATH",
  launchNote:
    "This is the real Node.js: the image's own `node` is a Bun-backed stand-in, and it comes after this one on PATH. `npm` and `npx` run with the plain `node`.",
});

export const node = createNodeDefinition({ dist: 'https://nodejs.org/dist' });
