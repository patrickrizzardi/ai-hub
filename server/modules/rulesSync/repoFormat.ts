import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { getFileInfo, resolveConfig } from 'prettier';
import type { Options } from 'prettier';
import { readBlob, treeEntries } from '../git/repoRead';
import type { TreeEntry } from '../git/repoRead';
import { FORMAT_TIMEOUT_MS, offThreadFormat } from './offThreadFormat';

/*
 * Formats the rule files the hub writes into a project's repository the way that project's own
 * `prettier --check` wants them, with Prettier itself. The configuration is the one in the
 * repository at the commit the file is written on, read from git objects and never from the hub's
 * disk: the files Prettier resolves for `.claude/rules/<name>.md` (a `.prettierrc*` or `package.json`
 * "prettier" key in the file's folder or the two above it; `.editorconfig` too), and the root
 * `.prettierignore`. Prettier's own resolver reads them, from a scratch copy of just those files.
 *
 * The options come from what the repository's own `prettier --check` would use:
 *
 *   a Prettier configuration (a .prettierrc* file, a package.json "prettier" key)
 *                                                 that configuration, with .editorconfig as Prettier applies it
 *   none, but `prettier` is a root package.json dependency or devDependency
 *                                                 Prettier's defaults plus .editorconfig: the repository
 *                                                 runs Prettier with no configuration, so a check with the
 *                                                 hub's single quotes would fail it
 *   none, and the repository does not use Prettier (no package.json, or one without the dependency)
 *                                                 the hub's own (HUB_PRETTIER_OPTIONS), ignoring .editorconfig
 *
 *   the path is in the repository's .prettierignore   the text is returned as it is
 *   a configuration the hub cannot use            RuleFormatError, so nothing is written
 *
 * A configuration written as code (`prettier.config.js`, `.prettierrc.ts`, ...) is refused, never
 * run: it would execute the repository's code inside the hub. A shared configuration named by a
 * string (`"prettier": "@org/config"`) is refused as well, since it lives in a package the hub does
 * not have. `plugins` are dropped: the formatted files are markdown, which Prettier formats with no
 * plugin, and loading a plugin the repository names would run its code too.
 */

// The hub's own `.prettierrc`, without its plugins (the tailwind plugin sorts class names, which
// markdown has none of). repoFormat.test.ts keeps the two equal.
export const HUB_PRETTIER_OPTIONS: Options = {
  semi: true,
  singleQuote: true,
  printWidth: 100,
  tabWidth: 2,
  useTabs: false,
  trailingComma: 'all',
  bracketSpacing: true,
  arrowParens: 'always',
  endOfLine: 'lf',
  singleAttributePerLine: false,
};

// Names a project's repository in an error about its Prettier configuration.
export const repositoryLabel = (project: { id: number; name: string }): string =>
  `Prettier setup of project ${project.id} (${project.name})`;

export class RuleFormatError extends Error {
  override readonly name = 'RuleFormatError';
}

// Formats `text`, the content of the file at `path` of the repository: the text as the repository's
// Prettier leaves it. Rejects with RuleFormatError when the repository's configuration cannot be used.
export type RuleFormatter = (text: string, path: string) => Promise<string>;

// What Prettier looks for in a folder, in the order it prefers them.
const DATA_CONFIGS = [
  'package.json',
  '.prettierrc',
  '.prettierrc.json',
  '.prettierrc.yaml',
  '.prettierrc.yml',
  '.prettierrc.json5',
] as const;
const CODE_CONFIGS = [
  '.prettierrc.js',
  '.prettierrc.ts',
  '.prettierrc.mjs',
  '.prettierrc.mts',
  '.prettierrc.cjs',
  '.prettierrc.cts',
  'prettier.config.js',
  'prettier.config.ts',
  'prettier.config.mjs',
  'prettier.config.mts',
  'prettier.config.cjs',
  'prettier.config.cts',
] as const;
const TOML_CONFIG = '.prettierrc.toml';
const EDITORCONFIG = '.editorconfig';
const IGNORE_FILE = '.prettierignore';

const decoder = new TextDecoder('utf-8', { fatal: true });

// The files of one folder of the repository the formatter cares about, by name.
type FolderFiles = Map<string, TreeEntry>;

const CARED_ABOUT: ReadonlySet<string> = new Set([
  ...DATA_CONFIGS,
  ...CODE_CONFIGS,
  TOML_CONFIG,
  EDITORCONFIG,
  IGNORE_FILE,
]);

// The folders from the repository's root down to the rules folder, each as its relative path.
const FOLDERS = ['', '.claude', '.claude/rules'] as const;

const subtreeOid = (entries: Array<TreeEntry>, name: string): string | null =>
  entries.find((entry) => entry.type === 'tree' && entry.name === name)?.oid ?? null;

// The files of the three folders that hold Prettier configuration, `.editorconfig` or `.prettierignore`.
const folderFilesAt = async (repoDir: string, sha: string): Promise<Map<string, FolderFiles>> => {
  const found = new Map<string, FolderFiles>();
  let tree: string | null = sha;
  for (const folder of FOLDERS) {
    if (tree === null) break;
    const { entries } = await treeEntries(repoDir, tree);
    found.set(
      folder,
      new Map(
        entries
          .filter((entry) => entry.type === 'blob' && CARED_ABOUT.has(entry.name))
          .map((entry) => [entry.name, entry]),
      ),
    );
    const next = FOLDERS[FOLDERS.indexOf(folder) + 1];
    tree = next === undefined ? null : subtreeOid(entries, next.slice(next.lastIndexOf('/') + 1));
  }
  return found;
};

const readText = async (repoDir: string, entry: TreeEntry, where: string): Promise<string> => {
  const { bytes, truncated } = await readBlob(repoDir, entry.oid);
  if (truncated) throw new RuleFormatError(`${where} is larger than the hub reads`);
  try {
    return decoder.decode(bytes);
  } catch {
    throw new RuleFormatError(`${where} is not UTF-8 text`);
  }
};

// The scratch copy of the repository's formatting files: what to write, by path.
interface Materialized {
  config: Map<string, string>;
  ignore: string | null;
  // the one configuration file Prettier would take, relative to the scratch copy; null when none
  configPath: string | null;
  // whether the root package.json lists `prettier` as a dependency or devDependency
  usesPrettier: boolean;
}

/*
 * Picks the one configuration file Prettier would take (the first of its search order, in the
 * nearest folder that has one) and copies it with the `.editorconfig` files and `.prettierignore`. Refuses a
 * configuration that is code or a name of a shared package. O(files in 3 folders) git reads.
 */
const materialize = async (
  repoDir: string,
  folders: Map<string, FolderFiles>,
  label: string,
): Promise<Materialized> => {
  const config = new Map<string, string>();
  const atIn = (folder: string, name: string): string =>
    folder === '' ? name : `${folder}/${name}`;
  for (const folder of FOLDERS) {
    const editorconfig = folders.get(folder)?.get(EDITORCONFIG);
    if (editorconfig === undefined) continue;
    const path = atIn(folder, EDITORCONFIG);
    config.set(path, await readText(repoDir, editorconfig, `${label}: ${path}`));
  }
  // Prettier searches from the file's folder upward and takes the first folder with a configuration
  let configPath: string | null = null;
  for (const folder of [...FOLDERS].reverse()) {
    if (configPath !== null) break;
    const files = folders.get(folder) ?? new Map<string, TreeEntry>();
    for (const name of [...DATA_CONFIGS, ...CODE_CONFIGS, TOML_CONFIG]) {
      const entry = files.get(name);
      if (entry === undefined) continue;
      const where = `${label}: ${atIn(folder, name)}`;
      if ((CODE_CONFIGS as ReadonlyArray<string>).includes(name)) {
        throw new RuleFormatError(
          `${where} is a script and the hub does not run a repository's code to format its files; use a .prettierrc or .prettierrc.json file`,
        );
      }
      const text = await readText(repoDir, entry, where);
      if (name === 'package.json') {
        const prettierKey = prettierKeyOf(text, where);
        // a package.json with no "prettier" key is not a configuration, to Prettier either
        if (prettierKey === undefined) continue;
        config.set(atIn(folder, name), JSON.stringify({ prettier: prettierKey }));
      } else {
        config.set(atIn(folder, name), text);
      }
      configPath = atIn(folder, name);
      break;
    }
  }
  const rootPackage = folders.get('')?.get('package.json');
  const usesPrettier =
    rootPackage !== undefined &&
    listsPrettier(await readText(repoDir, rootPackage, `${label}: package.json`), label);
  // a repository that does not use Prettier gets the hub's options alone: its .editorconfig is
  // about other tools' files, and the hub's standard is what such a repository is given
  if (configPath === null && !usesPrettier) {
    for (const path of [...config.keys()]) config.delete(path);
  }
  const ignoreEntry = folders.get('')?.get(IGNORE_FILE);
  const ignore =
    ignoreEntry === undefined
      ? null
      : await readText(repoDir, ignoreEntry, `${label}: ${IGNORE_FILE}`);
  return { config, ignore, configPath, usesPrettier };
};

// Whether a package.json (already known to be valid JSON when it was searched for a "prettier" key)
// lists `prettier` among its dependencies or devDependencies.
const listsPrettier = (text: string, label: string): boolean => {
  const parsed = ((): unknown => {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new RuleFormatError(`${label}: package.json is not valid JSON`);
    }
  })();
  if (typeof parsed !== 'object' || parsed === null) return false;
  const record = parsed as Record<string, unknown>;
  return ['dependencies', 'devDependencies'].some((field) => {
    const group = record[field];
    return typeof group === 'object' && group !== null && 'prettier' in group;
  });
};

// The "prettier" key of a package.json, or undefined without one; refuses a shared configuration.
const prettierKeyOf = (text: string, where: string): object | undefined => {
  const parsed = ((): unknown => {
    try {
      return JSON.parse(text);
    } catch {
      throw new RuleFormatError(`${where} is not valid JSON`);
    }
  })();
  const key =
    typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)['prettier']
      : undefined;
  if (key === undefined) return undefined;
  if (typeof key !== 'object' || key === null) {
    throw new RuleFormatError(
      `${where} names a shared Prettier configuration, which the hub cannot load; put the options in the package.json "prettier" key or a .prettierrc file`,
    );
  }
  return key;
};

const writeInto = async (root: string, files: Map<string, string>): Promise<void> => {
  for (const [path, text] of files) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
};

/*
 * Prettier searches for its configuration and the `.editorconfig` root from the file's folder up to
 * the filesystem's root, and loads what it finds there: a `prettier.config.js` or a package.json
 * "prettier" string above the scratch copy (in the temp folder, or `/`) would be imported and run
 * inside the hub. So the scratch copy is never searched from: the configuration is named outright
 * (the repository's own, or EMPTY_CONFIG when it has none), `getFileInfo` resolves none, and a
 * PROJECT_ROOT_MARKER (Prettier's own: a `.git` entry) ends the `.editorconfig` search at the copy.
 */
const EMPTY_CONFIG = '.hub-empty-prettierrc.json';
const PROJECT_ROOT_MARKER = '.git';

// What Prettier does with one file: leave it alone, or format it with these options.
type Settings = { ignored: true } | { ignored: false; options: Options };

// Prettier's own answer for `path`, from a scratch copy of the formatting files. Plugins are dropped
// (see the file's comment). O(1) scratch files, one resolve.
const settingsFor = async (
  material: Materialized,
  path: string,
  label: string,
): Promise<Settings> => {
  const scratch = await mkdtemp(join(tmpdir(), 'hub-prettier-'));
  try {
    if (material.ignore !== null) {
      const ignoreRoot = join(scratch, 'ignore');
      await writeInto(ignoreRoot, new Map([[IGNORE_FILE, material.ignore]]));
      const info = await getFileInfo(join(ignoreRoot, path), {
        ignorePath: join(ignoreRoot, IGNORE_FILE),
        resolveConfig: false,
      });
      if (info.ignored) return { ignored: true };
    }
    if (material.configPath === null && !material.usesPrettier) {
      return { ignored: false, options: HUB_PRETTIER_OPTIONS };
    }
    const configRoot = join(scratch, 'config');
    await writeInto(
      configRoot,
      new Map([
        ...material.config,
        [PROJECT_ROOT_MARKER, ''],
        ...(material.configPath === null ? [[EMPTY_CONFIG, '{}'] as const] : []),
      ]),
    );
    const resolved = await resolveConfig(join(configRoot, path), {
      config: join(configRoot, material.configPath ?? EMPTY_CONFIG),
      editorconfig: true,
      useCache: false,
    }).catch((error: unknown) => {
      // the scratch folder's name means nothing to the reader: say the repository's file instead
      const why = (error instanceof Error ? error.message : 'unreadable').replaceAll(
        `${configRoot}/`,
        '',
      );
      throw new RuleFormatError(
        `${label}: its Prettier configuration (${[...material.config.keys()].join(', ')}) cannot be read (${why})`,
      );
    });
    // Prettier's defaults when the repository uses Prettier with no options of its own
    if (resolved === null) return { ignored: false, options: {} };
    const { plugins: _plugins, ...options } = resolved;
    return { ignored: false, options };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
};

let formatTimeoutMs = FORMAT_TIMEOUT_MS;

// Sets the time limit of formatters made from now on; answers the call that puts the limit back.
export const overrideFormatTimeoutMs = (timeoutMs: number): (() => void) => {
  formatTimeoutMs = timeoutMs;
  return () => {
    formatTimeoutMs = FORMAT_TIMEOUT_MS;
  };
};

/*
 * The formatter for the repository at `repoDir`, as of commit `sha`. `label` names the repository in
 * an error (a project and where its files are). Reads git once for the formatting files; each path
 * is resolved once. Throws RuleFormatError when the repository's configuration cannot be used.
 */
export const formatterAt = async (
  repoDir: string,
  sha: string,
  label: string,
): Promise<RuleFormatter> => {
  const material = await materialize(repoDir, await folderFilesAt(repoDir, sha), label);
  const settingsByPath = new Map<string, Promise<Settings>>();
  // off the main thread, with a time limit: see offThreadFormat.ts
  const format = offThreadFormat(formatTimeoutMs);
  return async (text, path) => {
    const known = settingsByPath.get(path) ?? settingsFor(material, path, label);
    settingsByPath.set(path, known);
    const settings = await known;
    if (settings.ignored) return text;
    const formatted = await format(text, { ...settings.options, filepath: path });
    if (!formatted.ok) {
      throw new RuleFormatError(`${label}: Prettier cannot format ${path} (${formatted.why})`);
    }
    return formatted.text;
  };
};

// Formatters kept by commit: a commit's files never change, so the same one serves every pass that
// reads the same tip.
const FORMATTERS_KEPT = 64;
const formatters = new Map<string, Promise<RuleFormatter>>();

/*
 * formatterAt, kept for the commit: a pass over a tip nothing moved reads no git for it. A failed
 * one is not kept, and neither is one that has refused a file (a Prettier timeout, a settings read
 * that failed): the next pass for the commit gets a fresh formatter, so no failure outlives the pass
 * that met it. O(1) when kept.
 */
export const formatterFor = async (
  repoDir: string,
  sha: string,
  label: string,
): Promise<RuleFormatter> => {
  const key = `${repoDir}@${sha}`;
  const kept = formatters.get(key);
  if (kept !== undefined) return kept;
  const made: Promise<RuleFormatter> = formatterAt(repoDir, sha, label).then(
    (formatter): RuleFormatter =>
      async (text, path) => {
        try {
          return await formatter(text, path);
        } catch (error) {
          if (formatters.get(key) === made) formatters.delete(key);
          throw error;
        }
      },
  );
  formatters.set(key, made);
  if (formatters.size > FORMATTERS_KEPT) {
    const oldest = formatters.keys().next().value;
    if (oldest !== undefined) formatters.delete(oldest);
  }
  try {
    return await made;
  } catch (error) {
    formatters.delete(key);
    throw error;
  }
};
