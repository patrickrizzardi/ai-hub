import { expect, test } from 'bun:test';

import { returnPath } from './AuthGate';

// Bug: a sign-in sends the browser off the hub (an open redirect through the `from` the gate stores), or drops a real in-app path's search and hash. Tier: High (untrusted input: the location state a link can carry).
test.each([
  ['a path with search and hash', { from: '/library?tab=rules#r1' }, '/library?tab=rules#r1'],
  ['a protocol-relative host', { from: '//evil.example' }, '/'],
  ['a backslash a browser reads as a slash', { from: '/\\evil.example' }, '/'],
  ['a tab a browser strips', { from: '/\t/evil.example' }, '/'],
  ['a dot segment then a tab', { from: '/./\t/evil.example' }, '/'],
  ['a parent segment then a newline', { from: '/../\n/evil.example' }, '/'],
  ['a backslash inside a path', { from: '/a\\b' }, '/'],
  ['an absolute URL', { from: 'https://evil.example/' }, '/'],
  ['a javascript: URL', { from: 'javascript:alert(1)' }, '/'],
  ['an empty path', { from: '' }, '/'],
  ['no state', null, '/'],
  ['a from that is not a string', { from: 42 }, '/'],
] as const)('%s', (_case, state, path) => {
  expect(returnPath(state)).toBe(path);
});
