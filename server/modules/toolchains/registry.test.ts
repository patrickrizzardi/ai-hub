import { describe, expect, test } from 'bun:test';
import type { ToolchainDefinition } from './definition';
import { node } from './definitions/node';
import { installPath } from './paths';
import { createRegistry } from './registry';

/*
 * What the catalog accepts (registry.ts) and what reaches the filesystem as a path (paths.ts).
 * High tier: the registry is the one place the hub's downloads are held to HTTPS, and a version or
 * a name is joined into the path an install and a removal act on.
 */

describe('a definition the catalog refuses', () => {
  /*
   * Bug caught, one per row (High): a vendor reached over plain HTTP, so anyone on the path can
   * swap the archive and its checksum together; an origin with a path, which vendor.ts would
   * compare as a different origin from every address; a bin folder outside the install put on an
   * agent's PATH.
   */
  test.each<[string, Partial<ToolchainDefinition>, string]>([
    ['an http origin', { origins: ['http://nodejs.org'] }, 'is not a bare https:// origin'],
    [
      'an origin with a path',
      { origins: ['https://nodejs.org/dist'] },
      'is not a bare https:// origin',
    ],
    ['a bin folder outside the install', { binDirs: ['../bin'] }, 'is not inside its install'],
  ])('%s', (_name, change, says) => {
    expect(() => createRegistry([{ ...node, ...change }])).toThrow(says);
  });
});

describe('a path segment', () => {
  /*
   * Bug caught, one per row (High): a version that is `..` or holds a slash reaching the
   * filesystem, so a removal deletes a toolchain's every version or a folder outside the cache.
   */
  test.each([['..'], ['1.0/../../etc'], ['']])('"%s" is refused', (version) => {
    expect(() => installPath('/toolchains', 'node', version)).toThrow('cannot be');
  });
});
