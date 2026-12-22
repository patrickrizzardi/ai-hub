import { describe, expect, test } from 'bun:test';
import { orderMigrationNames } from '../database/migration-list';

describe('orderMigrationNames', () => {
  test.each([
    [
      'High: a fresh database gets the numbered migrations by number, then the stamped by stamp',
      ['2026_12_22_100000_b_later', '10-ten', '2-two', '2026_12_22_090000_a_earlier', '0-zero'],
      ['0-zero', '2-two', '10-ten', '2026_12_22_090000_a_earlier', '2026_12_22_100000_b_later'],
    ],
    [
      'High: a stamp orders by its date, not by its name or by a later number',
      ['2027_01_01_000000_aaa', '2026_12_31_235959_zzz', '184-last-number'],
      ['184-last-number', '2026_12_31_235959_zzz', '2027_01_01_000000_aaa'],
    ],
    [
      'High: two migrations with one stamp keep one fixed order, by name',
      ['2026_12_22_090000_b', '2026_12_22_090000_a'],
      ['2026_12_22_090000_a', '2026_12_22_090000_b'],
    ],
    ['High: no migrations is an empty chain', [], []],
  ])('%s', (_case, names, expected) => {
    expect(orderMigrationNames(names)).toEqual(expected);
  });

  test.each([
    ['High: two numbered migrations with one prefix', ['5-a', '5-b'], 'share the prefix 5'],
    ['High: a name in neither form', ['5-a', 'add_users'], 'add_users'],
    ['High: a stamp with a capital letter', ['2026_12_22_090000_Add'], '2026_12_22_090000_Add'],
    ['High: a stamp missing its seconds', ['2026_12_22_0900_add'], '2026_12_22_0900_add'],
    ['High: a stamp with no name after it', ['2026_12_22_090000'], '2026_12_22_090000'],
  ])('%s', (_case, names, message) => {
    expect(() => orderMigrationNames(names)).toThrow(message);
  });
});
