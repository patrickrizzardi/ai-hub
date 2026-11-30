import type { MissingToolchain } from '../../../shared/validation/Toolchains';

/*
 * What a repository's root asks of the toolchains (card #457): the pure part, from the names of the
 * root's files and the text of its package.json. The reading of the repository is repoNeedsRead.ts.
 *
 *   Cargo.toml -> rust, package.json -> node, pyproject.toml -> python, go.mod -> go
 *
 * A package.json asks for node unless the repo is Bun-only: a `bun.lock` or `bun.lockb` at the root
 * and neither an `engines.node` field nor an `.nvmrc`. The image ships Bun. A package.json with no
 * Bun lockfile (npm, yarn, pnpm) asks for node whatever it says.
 */

// The root file that asks for each toolchain, in the order the answer lists them.
export const NEEDS_FILE_OF_TOOLCHAIN: ReadonlyArray<{ toolchain: string; file: string }> = [
  { toolchain: 'rust', file: 'Cargo.toml' },
  { toolchain: 'node', file: 'package.json' },
  { toolchain: 'python', file: 'pyproject.toml' },
  { toolchain: 'go', file: 'go.mod' },
];

export const NVMRC_FILE = '.nvmrc';
export const BUN_LOCKFILES: ReadonlyArray<string> = ['bun.lock', 'bun.lockb'];

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

// Whether a package.json's text names a Node engine. A text that is not a JSON object names none.
export const namesNodeEngine = (packageJson: string): boolean => {
  const parsed = parseJson(packageJson);
  if (typeof parsed !== 'object' || parsed === null) return false;
  const { engines } = parsed as { engines?: unknown };
  if (typeof engines !== 'object' || engines === null) return false;
  const { node } = engines as { node?: unknown };
  return typeof node === 'string' && node.trim() !== '';
};

/*
 * The toolchains the root's files ask for, as { toolchain, file } in NEEDS_FILE_OF_TOOLCHAIN's order.
 * `rootNames` are the names of the root's files; `packageJson` is the text of its package.json
 * (null when there is none). O(1): a fixed number of names.
 */
export const neededByRoot = (
  rootNames: ReadonlySet<string>,
  packageJson: string | null,
): Array<{ toolchain: string; file: string }> =>
  NEEDS_FILE_OF_TOOLCHAIN.filter(({ toolchain, file }) => {
    if (!rootNames.has(file)) return false;
    if (toolchain !== 'node') return true;
    const isBunOnly =
      BUN_LOCKFILES.some((lockfile) => rootNames.has(lockfile)) &&
      !rootNames.has(NVMRC_FILE) &&
      !(packageJson !== null && namesNodeEngine(packageJson));
    return !isBunOnly;
  });

// The needs no pick covers, with the catalog's label (`labelOf`), keeping the order.
export const missingOf = (
  needed: ReadonlyArray<{ toolchain: string; file: string }>,
  attached: ReadonlySet<string>,
  labelOf: (toolchain: string) => string,
): Array<MissingToolchain> =>
  needed
    .filter(({ toolchain }) => !attached.has(toolchain))
    .map(({ toolchain, file }) => ({ toolchain, label: labelOf(toolchain), file }));
