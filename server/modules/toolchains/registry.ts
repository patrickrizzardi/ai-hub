import { isAbsolute } from 'node:path';
import { mayLaunchSet, staysBelowRoot, staysInside } from './definition';
import type { ToolchainDefinition } from './definition';
import { blender } from './definitions/blender';
import { ffmpeg } from './definitions/ffmpeg';
import { go } from './definitions/go';
import { inkscape } from './definitions/inkscape';
import { llvm } from './definitions/llvm';
import { node } from './definitions/node';
import { playwright } from './definitions/playwright';
import { python } from './definitions/python';
import { rust } from './definitions/rust';
import { ToolchainsError } from './errors';

/*
 * The catalog: every toolchain the hub can install, in the order the Settings page lists them. A
 * ninth toolchain is a file in definitions/ and one line in `catalog`.
 *
 * createRegistry checks each definition as it is listed, so a malformed one fails the hub's start,
 * not its first install or launch: a name in the catalog's grammar, origins that are bare HTTPS
 * origins (scheme, host and an optional port, nothing else), binDirs, versioned programs, files
 * and program aliases that stay inside the install (an archive's `into` and `drop` are known only
 * once a release is read, so install.ts checks those before it downloads), and a launch environment that sets no variable the hub's confinement
 * owns (definition.ts mayLaunchSet), none that another definition sets, and only absolute PATH
 * folders. The environment is checked by calling it once with stand-in paths: every definition's
 * names are fixed, and the launch drops a forbidden one whatever paths it is called with.
 * HTTPS is enforced here, once, for every vendor address: vendor.ts follows a definition's origins
 * exactly, and only a test passes it others.
 */

const catalog: ReadonlyArray<ToolchainDefinition> = [
  node,
  python,
  go,
  rust,
  playwright,
  ffmpeg,
  blender,
  inkscape,
  llvm,
];

export const TOOLCHAIN_NAME = /^[a-z][a-z0-9-]{0,31}$/;

export interface Registry {
  list: () => ReadonlyArray<ToolchainDefinition>;
  // the definition, or ToolchainsError notFound
  get: (name: string) => ToolchainDefinition;
  // the definition, or null: for reading a stored name whose toolchain may have left the catalog
  find: (name: string) => ToolchainDefinition | null;
}

const checkOrigin = (name: string, origin: string): void => {
  if (!URL.canParse(origin)) throw new Error(`Toolchain "${name}" names no origin: ${origin}`);
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.origin !== origin) {
    throw new Error(`Toolchain "${name}" origin ${origin} is not a bare https:// origin`);
  }
};

const checkBinDir = (name: string, dir: string): void => {
  if (!staysInside(dir) || dir === '') {
    throw new Error(`Toolchain "${name}" bin folder ${dir} is not inside its install`);
  }
};

// A file or link the definition makes: inside the install, and below its root.
const checkMade = (name: string, what: string, path: string): void => {
  if (!staysBelowRoot(path)) {
    throw new Error(`Toolchain "${name}" ${what} ${path} is not inside its install`);
  }
};

const PROGRAM_NAME = /^[a-z][a-z0-9_.+-]{0,31}$/;

const checkLaunch = (definition: ToolchainDefinition, setBy: Map<string, string>): void => {
  const { name } = definition;
  for (const program of definition.versionedPrograms) {
    if (!PROGRAM_NAME.test(program.name)) {
      throw new Error(`Toolchain "${name}" program name "${program.name}" is not a command name`);
    }
    checkBinDir(name, program.path);
  }
  const probe = definition.environment({
    install: `/toolchains/${name}/0`,
    cache: `/toolchains/.cache/0/${name}`,
  });
  for (const variable of Object.keys(probe.env)) {
    if (!mayLaunchSet(variable)) {
      throw new Error(`Toolchain "${name}" sets ${variable}, which the hub's confinement owns`);
    }
    const other = setBy.get(variable);
    if (other !== undefined) {
      throw new Error(`Toolchains "${other}" and "${name}" both set ${variable}`);
    }
    setBy.set(variable, name);
  }
  for (const dir of probe.path) {
    if (!isAbsolute(dir)) throw new Error(`Toolchain "${name}" PATH folder ${dir} is not absolute`);
  }
};

export const createRegistry = (definitions: ReadonlyArray<ToolchainDefinition>): Registry => {
  const byName = new Map<string, ToolchainDefinition>();
  const setBy = new Map<string, string>();
  for (const definition of definitions) {
    if (!TOOLCHAIN_NAME.test(definition.name)) {
      throw new Error(`Toolchain name "${definition.name}" is not a catalog key`);
    }
    if (byName.has(definition.name)) {
      throw new Error(`Toolchain "${definition.name}" is listed twice`);
    }
    if (definition.origins.length === 0) {
      throw new Error(`Toolchain "${definition.name}" names no origin`);
    }
    for (const origin of definition.origins) checkOrigin(definition.name, origin);
    for (const dir of definition.binDirs) checkBinDir(definition.name, dir);
    // its files are the same for every version; a stand-in version reads their paths
    for (const { path } of definition.files?.('0', `/toolchains/${definition.name}/0`) ?? []) {
      checkMade(definition.name, 'file', path);
    }
    for (const path of definition.requires ?? []) checkMade(definition.name, 'required file', path);
    for (const { path, target } of definition.aliases ?? []) {
      checkMade(definition.name, 'program alias', path);
      checkMade(definition.name, 'program alias target', target);
    }
    checkLaunch(definition, setBy);
    byName.set(definition.name, definition);
  }
  return {
    list: () => [...byName.values()],
    get: (name) => {
      const found = byName.get(name);
      if (found === undefined) {
        throw new ToolchainsError(`No toolchain "${name}"`, 'notFound', 'unknownToolchain');
      }
      return found;
    },
    find: (name) => byName.get(name) ?? null,
  };
};

export const registry = createRegistry(catalog);
