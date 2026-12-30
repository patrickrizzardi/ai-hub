import { expect, test } from 'bun:test';

import { tabOf, tabParam, usageTabs } from './tabs';

test.each<[string | null, string]>([
  [null, 'spend'],
  ['', 'spend'],
  ['spend', 'spend'],
  ['efficiency', 'efficiency'],
  ['rules', 'rules'],
  ['Efficiency', 'spend'],
  ['nope', 'spend'],
])(
  'High: tabOf(%p) is %s (bug: a reload, a link or a typo in ?tab= lands on a blank page instead of Spend, or Spend writes ?tab=spend into the address)',
  (word, tab) => {
    expect(tabOf(word)).toBe(tab as ReturnType<typeof tabOf>);
  },
);

test('every tab survives a trip through the address, Spend leaves it out, and the strip keeps the mockup order', () => {
  for (const tab of usageTabs) {
    expect(tabOf(tabParam(tab.id))).toBe(tab.id);
  }
  expect(tabParam('spend')).toBeNull();
  expect(usageTabs.map((tab) => tab.id)).toEqual([
    'spend',
    'quality',
    'efficiency',
    'tools',
    'reliability',
    'rules',
    'waiting',
    'trends',
    'machine',
  ]);
});
