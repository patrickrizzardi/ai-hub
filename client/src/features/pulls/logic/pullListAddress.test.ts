import { expect, test } from 'bun:test';

import { pullListAddressOf, pullListParamsOf } from './pullListAddress';

test('High: an address with no words opening a filtered or empty list: nothing opens Open for every project with no search', () => {
  expect(pullListAddressOf(new URLSearchParams(''))).toEqual({
    tab: 'open',
    projectId: null,
    query: '',
  });
});

test('High: a tab, project or search lost or altered on the way into or out of the address: they round-trip', () => {
  const address = { tab: 'merged', projectId: 3, query: 'streak freeze' } as const;
  const params = pullListParamsOf(address);
  expect(params.toString()).toBe('prs=merged&project=3&q=streak+freeze');
  expect(pullListAddressOf(params)).toEqual(address);
});

test('High: default choices written into the address, so a shared link never matches the bare one: Open and an empty filter leave no word', () => {
  expect(pullListParamsOf({ tab: 'open', projectId: null, query: '' }).toString()).toBe('');
});

test('High: a hand-edited address with a bad tab or project id crashing or filtering to nothing: a bad tab falls back to Open and a bad project to all', () => {
  expect(pullListAddressOf(new URLSearchParams('prs=deleted&project=abc')).tab).toBe('open');
  expect(pullListAddressOf(new URLSearchParams('project=abc')).projectId).toBeNull();
  expect(pullListAddressOf(new URLSearchParams('project=-4')).projectId).toBeNull();
  expect(pullListAddressOf(new URLSearchParams('project=2.5')).projectId).toBeNull();
});
