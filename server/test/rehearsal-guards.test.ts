import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  assertDistinct,
  assertScratchName,
  compareCounts,
  isLeftover,
  scratchName,
} from '../database/rehearsal-guards';

/*
 * The migration rehearsal's guards and its row-loss verdict (database/rehearsal-guards.ts). High
 * tier (production data integrity): the rehearsal is what stands between a migration and the real
 * hub database, and each guard below is the one thing that keeps a write off it.
 */

describe('assertScratchName', () => {
  // Bug caught: a write (create, restore, migrate, drop) aimed at a database that is not a rehearsal
  // scratch, above all the real one, or a name that breaks out of the SQL it is written into.
  test.each([
    ['the real database', 'hub', 'hub', true],
    ['a scratch name equal to the real name', 'hub_rehearsal_x', 'hub_rehearsal_x', true],
    ['the prefix alone', 'hub_rehearsal_', 'hub', true],
    ['an empty name', '', 'hub', true],
    ['another prefix', 'hub_test_1', 'hub', true],
    ['the prefix not at the start', 'x_hub_rehearsal_1', 'hub', true],
    ['an upper-case letter', 'hub_rehearsal_A', 'hub', true],
    ['a quote', 'hub_rehearsal_1"; DROP DATABASE "hub', 'hub', true],
    ['a scratch name', 'hub_rehearsal_20261101_210507_ab12cd34', 'hub', false],
  ])('%s', (_case, scratch, real, refused) => {
    const check = (): void => assertScratchName(scratch, real);
    if (refused) expect(check).toThrow('Refusing');
    else expect(check).not.toThrow();
  });

  // Bug caught: the generated name failing its own guard, so every rehearsal refuses to start.
  test('a generated name passes', () => {
    expect(() =>
      assertScratchName(scratchName(new Date('2026-11-01T21:05:07.199Z')), 'hub'),
    ).not.toThrow();
    expect(scratchName(new Date('2026-11-01T21:05:07.199Z'))).toStartWith(
      'hub_rehearsal_20261101_210507_',
    );
  });
});

describe('isLeftover', () => {
  const now = new Date('2026-11-01T21:05:07.000Z');
  // Bug caught: the sweep dropping the scratch of a rehearsal running beside it (created, not yet
  // connected to), or dropping anything that is not a rehearsal scratch, the real database above all.
  test.each([
    ['made a second ago', 'hub_rehearsal_20261101_210506_ab12cd34', 'hub', false],
    ['made 59 minutes ago', 'hub_rehearsal_20261101_200607_ab12cd34', 'hub', false],
    ['made 61 minutes ago', 'hub_rehearsal_20261101_200407_ab12cd34', 'hub', true],
    ['made yesterday', 'hub_rehearsal_20261031_210507_ab12cd34', 'hub', true],
    ['with no time in its name', 'hub_rehearsal_leftover', 'hub', true],
    ['not a scratch name', 'hub_test_20261031_210507', 'hub', false],
    [
      'the real database',
      'hub_rehearsal_20261031_210507_x',
      'hub_rehearsal_20261031_210507_x',
      false,
    ],
  ])('%s', (_case, name, real, leftover) => {
    expect(isLeftover(name, real, now)).toBe(leftover);
  });
});

describe('assertDistinct', () => {
  const real = { name: 'hub', oid: 16_384, systemId: '7400000000000000001' };
  // Bug caught: the scratch connection resolving to the real database (a name mix-up, or the same
  // database reached by two names), so the migrations run on the real data.
  test.each([
    ['the same database', { ...real }, true],
    ['the same oid on the same server', { ...real, name: 'hub_rehearsal_1' }, true],
    ['the same name on another server', { ...real, systemId: '1' }, true],
    [
      'another database on the same server',
      { ...real, name: 'hub_rehearsal_1', oid: 16_999 },
      false,
    ],
    ['the same oid on another server', { ...real, name: 'hub_rehearsal_1', systemId: '1' }, false],
  ])('%s', (_case, scratch, refused) => {
    const check = (): void => assertDistinct(real, scratch);
    if (refused) expect(check).toThrow('Refusing');
    else expect(check).not.toThrow();
  });
});

describe('compareCounts', () => {
  // Bug caught: a table that lost rows passing the rehearsal (the one thing it exists to catch), a
  // declared loss failing it, or a table the migrations made or emptied on purpose miscounted.
  test.each([
    [
      'nothing changed',
      { a: 3 },
      { a: 3 },
      {},
      { lost: [], grew: [], added: [], dropped: [], undeclared: [] },
    ],
    [
      'a row lost',
      { a: 3 },
      { a: 2 },
      {},
      {
        lost: [{ table: 'a', before: 3, after: 2 }],
        grew: [],
        added: [],
        dropped: [],
        undeclared: ['a'],
      },
    ],
    [
      'every row lost',
      { a: 1 },
      { a: 0 },
      {},
      {
        lost: [{ table: 'a', before: 1, after: 0 }],
        grew: [],
        added: [],
        dropped: [],
        undeclared: ['a'],
      },
    ],
    [
      'a table with rows dropped',
      { a: 4 },
      {},
      {},
      {
        lost: [{ table: 'a', before: 4, after: 0 }],
        grew: [],
        added: [],
        dropped: [],
        undeclared: ['a'],
      },
    ],
    [
      'an empty table dropped',
      { a: 0 },
      {},
      {},
      { lost: [], grew: [], added: [], dropped: ['a'], undeclared: [] },
    ],
    [
      'a loss declared',
      { a: 3, b: 3 },
      { a: 1, b: 2 },
      { a: '50: drops expired rows' },
      {
        lost: [
          { table: 'a', before: 3, after: 1, reason: '50: drops expired rows' },
          { table: 'b', before: 3, after: 2 },
        ],
        grew: [],
        added: [],
        dropped: [],
        undeclared: ['b'],
      },
    ],
    [
      'rows gained and a table added',
      { a: 1 },
      { a: 2, b: 0 },
      {},
      {
        lost: [],
        grew: [{ table: 'a', before: 1, after: 2 }],
        added: ['b'],
        dropped: [],
        undeclared: [],
      },
    ],
    [
      'an empty database',
      {},
      {},
      {},
      { lost: [], grew: [], added: [], dropped: [], undeclared: [] },
    ],
  ])('%s', (_case, before, after, declared, report) => {
    expect(compareCounts(before, after, declared)).toEqual(report);
  });
});

// Bug caught: the rehearsal growing a path that rolls a migration back, on the copy or (worse) on
// the real database; it applies migrations and nothing else.
test('the rehearsal never imports or calls the rollback runner', async () => {
  const source = await readFile(join(import.meta.dir, '../database/rehearse.ts'), 'utf8');
  expect(source).not.toMatch(/from '\.\/rollback'|rollback\(/);
});
