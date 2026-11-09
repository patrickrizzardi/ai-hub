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
   * agent's PATH; a definition that sets a variable the confinement owns (HOME, which would move
   * the CLI's transcripts, a proxy variable, the loader's LD_PRELOAD), a versioned program
   * outside the install linked onto PATH, or a file or program alias the hub writes at install
   * time outside the install (found at the first install instead of the hub's start).
   */
  test.each<[string, Partial<ToolchainDefinition>, string]>([
    ['an http origin', { origins: ['http://nodejs.org'] }, 'is not a bare https:// origin'],
    [
      'an origin with a path',
      { origins: ['https://nodejs.org/dist'] },
      'is not a bare https:// origin',
    ],
    ['a bin folder outside the install', { binDirs: ['../bin'] }, 'is not inside its install'],
    ...['HOME', 'HTTPS_PROXY', 'LD_PRELOAD'].map(
      (variable): [string, Partial<ToolchainDefinition>, string] => [
        `an environment that sets ${variable}`,
        { environment: () => ({ env: { [variable]: '/planted' }, path: [] }) },
        `sets ${variable}, which the hub's confinement owns`,
      ],
    ),
    [
      'a versioned program outside the install',
      { versionedPrograms: [{ name: 'node', path: '../../usr/bin/env' }] },
      'is not inside its install',
    ],
    [
      'a file written outside the install',
      { files: () => [{ path: '../planted', content: 'x', executable: false }] },
      'file ../planted is not inside its install',
    ],
    [
      'a program alias that points outside the install',
      { aliases: [{ path: 'bin/node', target: '../../usr/bin/env' }] },
      'program alias target ../../usr/bin/env is not inside its install',
    ],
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
