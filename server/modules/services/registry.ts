import { SERVICE_NAME, SERVICE_VERSION } from '../../../shared/validation/Services';
import type { ServiceDefinition } from './definition';
import { dragonfly } from './definitions/dragonfly';
import { mysql } from './definitions/mysql';
import { postgres } from './definitions/postgres';
import { ServicesError } from './errors';

/*
 * The catalog: every service the hub can run, in the order the Settings page lists them. A fourth
 * service is a file in definitions/ and one line in `catalog`.
 *
 * createRegistry checks each definition as it is listed (a name and a repository in their
 * grammars, an image registry with a URL and an image path, a default version it can map), so a
 * malformed one fails the hub's start, not its first
 * use. imageOf is the one place an image reference is built: always the definition's own repository
 * and a tag from a version the owner allowed, so no setting can name another registry, another
 * repository or a digest.
 */

const catalog: ReadonlyArray<ServiceDefinition> = [postgres, mysql, dragonfly];

// A repository reference with an optional registry host and no tag or digest (Docker's grammar).
const REPOSITORY =
  /^(?:[a-z0-9]+(?:[.-][a-z0-9]+)*(?::\d+)?\/)?[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*(?:\/[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*)*$/;

// Docker's tag grammar.
export const IMAGE_TAG = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

export interface Registry {
  list: () => ReadonlyArray<ServiceDefinition>;
  // the definition, or ServicesError notFound
  get: (name: string) => ServiceDefinition;
  // the definition, or null: for reading a stored row whose service may have left the catalog
  find: (name: string) => ServiceDefinition | null;
}

// The image for a version: refused unless the version is in the allowed list and maps to a tag.
export const imageOf = (
  definition: ServiceDefinition,
  version: string,
  allowedVersions: ReadonlyArray<string>,
): string => {
  if (!SERVICE_VERSION.test(version)) {
    throw new ServicesError(`"${version}" is not a version`, 'invalid');
  }
  if (!allowedVersions.includes(version)) {
    throw new ServicesError(
      `${definition.label} ${version} is not an allowed version; allow it in Settings › Services`,
      'conflict',
    );
  }
  const tag = definition.tagOf(version);
  if (!IMAGE_TAG.test(tag)) {
    throw new ServicesError(
      `${definition.label} ${version} does not map to an image tag`,
      'invalid',
    );
  }
  return `${definition.repository}:${tag}`;
};

export const createRegistry = (definitions: ReadonlyArray<ServiceDefinition>): Registry => {
  const byName = new Map<string, ServiceDefinition>();
  for (const definition of definitions) {
    if (!SERVICE_NAME.test(definition.name)) {
      throw new Error(`Service name "${definition.name}" is not a catalog key`);
    }
    if (byName.has(definition.name)) {
      throw new Error(`Service "${definition.name}" is listed twice`);
    }
    if (!REPOSITORY.test(definition.repository)) {
      throw new Error(`Service "${definition.name}" names no repository: ${definition.repository}`);
    }
    const { url, repository } = definition.imageRegistry;
    if (!URL.canParse(url) || new URL(url).pathname !== '/' || !REPOSITORY.test(repository)) {
      throw new Error(`Service "${definition.name}" names no image registry: ${url} ${repository}`);
    }
    if (definition.defaultVersions.length === 0) {
      throw new Error(`Service "${definition.name}" has no default version`);
    }
    for (const version of definition.defaultVersions) {
      imageOf(definition, version, definition.defaultVersions);
    }
    byName.set(definition.name, definition);
  }
  return {
    list: () => [...byName.values()],
    get: (name) => {
      const found = byName.get(name);
      if (found === undefined) throw new ServicesError(`No service "${name}"`, 'notFound');
      return found;
    },
    find: (name) => byName.get(name) ?? null,
  };
};

export const registry = createRegistry(catalog);
