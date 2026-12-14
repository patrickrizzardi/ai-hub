import { expect, test } from 'bun:test';
import fc from 'fast-check';

import { assertProperty } from './assertProperty';
import { mergeField } from './threeWayMerge';

const MAX_SET_SIZE = 12;
const MEMBER_RANGE = 20;

const memberSet = fc.uniqueArray(fc.integer({ min: 0, max: MEMBER_RANGE }), {
  maxLength: MAX_SET_SIZE,
});

const mergeSets = (base: Array<number>, ours: Array<number>, theirs: Array<number>) =>
  mergeField({ field: 'tools', kind: 'set', base, ours, theirs });

const sorted = (members: Array<number>): Array<number> => [...members].sort((a, b) => a - b);

test('Medium: both sides adding a member keeps both additions', () => {
  expect(mergeSets([1], [1, 2], [1, 3]).value).toEqual([1, 2, 3]);
});

test('High: a set merge loses an addition, restores a removed member or invents a member', () => {
  assertProperty(
    fc.property(memberSet, memberSet, memberSet, (base, ours, theirs) => {
      const merged = mergeSets(base, ours, theirs);
      const keptByBoth = base.filter((member) => ours.includes(member) && theirs.includes(member));
      const addedBySide = [...ours, ...theirs].filter((member) => !base.includes(member));
      const expectedMembers = sorted([...new Set([...keptByBoth, ...addedBySide])]);
      return (
        merged.clash === null &&
        sorted(merged.value as Array<number>).join() === expectedMembers.join()
      );
    }),
  );
});
