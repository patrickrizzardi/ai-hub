import { describe, expect, test } from 'bun:test';
import { missingOf, namesNodeEngine, neededByRoot } from './repoNeeds';

const names = (...files: Array<string>): Set<string> => new Set(files);

describe('namesNodeEngine', () => {
  test('is true for an engines.node field', () => {
    expect(namesNodeEngine('{"engines":{"node":">=20"}}')).toBe(true);
  });

  test.each([
    ['no engines', '{"name":"x"}'],
    ['engines without node', '{"engines":{"bun":">=1"}}'],
    ['a blank node engine', '{"engines":{"node":"  "}}'],
    ['a node engine that is not text', '{"engines":{"node":20}}'],
    ['engines that is not an object', '{"engines":"node"}'],
    ['a document that is not an object', '[1]'],
    ['text that is not JSON', 'not json'],
  ])('is false for %s', (_what, text) => {
    expect(namesNodeEngine(text)).toBe(false);
  });
});

describe('neededByRoot', () => {
  test('maps each root file to its toolchain, in the catalog order', () => {
    const needed = neededByRoot(
      names('go.mod', 'pyproject.toml', 'Cargo.toml', 'package.json', '.nvmrc'),
      '{}',
    );
    expect(needed).toEqual([
      { toolchain: 'rust', file: 'Cargo.toml' },
      { toolchain: 'node', file: 'package.json' },
      { toolchain: 'python', file: 'pyproject.toml' },
      { toolchain: 'go', file: 'go.mod' },
    ]);
  });

  test('a repo with none of the files needs nothing', () => {
    expect(neededByRoot(names('README.md', 'src'), null)).toEqual([]);
  });

  const nodeNeeded = [{ toolchain: 'node', file: 'package.json' }];

  test.each([
    ['bun.lock', ['package.json', 'bun.lock'], '{"name":"x"}', []],
    ['bun.lockb', ['package.json', 'bun.lockb'], '{"name":"x"}', []],
    [
      'an npm repo with no engines',
      ['package.json', 'package-lock.json'],
      '{"name":"x"}',
      nodeNeeded,
    ],
    ['a package.json with no lockfile', ['package.json'], '{"name":"x"}', nodeNeeded],
    [
      'a bun.lock repo with engines.node',
      ['package.json', 'bun.lock'],
      '{"engines":{"node":"22"}}',
      nodeNeeded,
    ],
    ['a bun.lock repo with an .nvmrc', ['package.json', 'bun.lock', '.nvmrc'], '{}', nodeNeeded],
  ])('node need of %s', (_what, files, packageJson, expected) => {
    expect(neededByRoot(names(...files), packageJson)).toEqual(expected);
  });

  test('an .nvmrc with no package.json needs nothing', () => {
    expect(neededByRoot(names('.nvmrc'), null)).toEqual([]);
  });
});

describe('missingOf', () => {
  const needed = [
    { toolchain: 'rust', file: 'Cargo.toml' },
    { toolchain: 'go', file: 'go.mod' },
  ];
  const labelOf = (toolchain: string): string => toolchain.toUpperCase();

  test('lists the needs no pick covers, with their labels', () => {
    expect(missingOf(needed, new Set(['go']), labelOf)).toEqual([
      { toolchain: 'rust', label: 'RUST', file: 'Cargo.toml' },
    ]);
  });

  test('is empty when every need is attached', () => {
    expect(missingOf(needed, new Set(['rust', 'go', 'node']), labelOf)).toEqual([]);
  });
});
