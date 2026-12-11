import { describe, expect, test } from 'bun:test';
import { allowedCpusFromStatus, parseCpuList, slotLayout } from './layout';

const GEOMETRY = { slotCores: 4, reservedDivisor: 4, minReservedCores: 2 };
const cpusUpTo = (count: number): Array<number> => Array.from({ length: count }, (_, cpu) => cpu);

describe('parseCpuList', () => {
  test.each([
    ['0-15', cpusUpTo(16)],
    ['0-3,8,10-11', [0, 1, 2, 3, 8, 10, 11]],
    ['5', [5]],
    ['3,1,1\n', [1, 3]],
  ])('High: a wrong core set when the kernel lists %p', (list, expected) => {
    expect(parseCpuList(list)).toEqual(expected);
  });

  test.each(['', 'a', '3-1', '1-', '1,,2'])(
    'High: a bad list %p is refused, not guessed',
    (list) => {
      expect(() => parseCpuList(list)).toThrow('Not a CPU list');
    },
  );

  test('High: the allowed list is read from /proc/self/status', () => {
    expect(
      allowedCpusFromStatus('Name:\tbun\nCpus_allowed_list:\t0-2,4\nMems_allowed:\t1\n'),
    ).toEqual([0, 1, 2, 4]);
    expect(() => allowedCpusFromStatus('Name:\tbun\n')).toThrow('Cpus_allowed_list');
  });
});

describe('slotLayout', () => {
  test('High: 16 cores make three 4-core slots and keep the last four for the hub', () => {
    expect(slotLayout(cpusUpTo(16), GEOMETRY)).toEqual({
      slots: [
        [0, 1, 2, 3],
        [4, 5, 6, 7],
        [8, 9, 10, 11],
      ],
      reserved: [12, 13, 14, 15],
    });
  });

  test.each([
    [4, 0],
    [5, 0],
    [6, 1],
    [8, 1],
    [10, 2],
    [32, 6],
  ])('High: %p cores make %p slots and never overlap the reserve', (cores, slotCount) => {
    const layout = slotLayout(cpusUpTo(cores), GEOMETRY);
    expect(layout.slots).toHaveLength(slotCount);
    expect(layout.reserved.length).toBeGreaterThanOrEqual(2);
    expect(
      [...layout.slots.flat(), ...layout.reserved].sort((left, right) => left - right),
    ).toEqual(cpusUpTo(cores));
  });

  test('High: a container allowed non-contiguous cores gets slots from exactly those cores', () => {
    const allowed = [2, 3, 6, 7, 10, 11, 14, 15];
    const layout = slotLayout(allowed, GEOMETRY);
    expect(layout.slots).toEqual([[2, 3, 6, 7]]);
    expect(layout.reserved).toEqual([10, 11, 14, 15]);
  });
});
