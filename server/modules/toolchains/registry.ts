import { isAbsolute, normalize } from 'node:path';
import type { ToolchainDefinition } from './definition';
import { go } from './definitions/go';
import { node } from './definitions/node';
import { python } from './definitions/python';
import { rust } from './definitions/rust';
import { ToolchainsError } from './errors';

/*
 * The catalog: every toolchain the hub can install, in the order the Settings page lists them. A
 * fifth toolchain is a file in definitions/ and one line in `catalog`.
 *
 * createRegistry checks each definition as it is listed, so a malformed one fails the hub's start,
 * not its first install: a name in the catalog's grammar, origins that are bare HTTPS origins
 * (scheme, host and an optional port, nothing else), and binDirs that stay inside the install.
 * HTTPS is enforced here, once, for every vendor address: vendor.ts follows a definition's origins
 * exactly, and only a test passes it others.
 */

const catalog: ReadonlyArray<ToolchainDefinition> = [node, python, go, rust];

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
  const normal = normalize(dir);
  if (isAbsolute(dir) || normal === '..' || normal.startsWith('../') || dir === '') {
    throw new Error(`Toolchain "${name}" bin folder ${dir} is not inside its install`);
  }
};

export const createRegistry = (definitions: ReadonlyArray<ToolchainDefinition>): Registry => {
  const byName = new Map<string, ToolchainDefinition>();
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
