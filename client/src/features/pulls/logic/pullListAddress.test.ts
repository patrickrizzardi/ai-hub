import { expect, test } from 'bun:test';

import { pullListAddressOf, pullListParamsOf } from './pullListAddress';

test('an address with nothing opens Open for every project with no search', () => {
  expect(pullListAddressOf(new URLSearchParams(''))).toEqual({
    tab: 'open',
    projectId: null,
    query: '',
  });
});

test('the tab, project and search round-trip through the address', () => {
  const address = { tab: 'merged', projectId: 3, query: 'streak freeze' } as const;
  const params = pullListParamsOf(address);
  expect(params.toString()).toBe('prs=merged&project=3&q=streak+freeze');
  expect(pullListAddressOf(params)).toEqual(address);
});

test('Open and an empty filter leave no word in the address', () => {
  expect(pullListParamsOf({ tab: 'open', projectId: null, query: '' }).toString()).toBe('');
});

test('a tab word that is not one falls back to Open, and a project that is not a number to all', () => {
  expect(pullListAddressOf(new URLSearchParams('prs=deleted&project=abc')).tab).toBe('open');
  expect(pullListAddressOf(new URLSearchParams('project=abc')).projectId).toBeNull();
  expect(pullListAddressOf(new URLSearchParams('project=-4')).projectId).toBeNull();
  expect(pullListAddressOf(new URLSearchParams('project=2.5')).projectId).toBeNull();
});
