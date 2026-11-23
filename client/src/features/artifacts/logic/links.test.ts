import { expect, test } from 'bun:test';

import { artifactIdsIn, boardIdsIn } from './links';

const first = '3f2b1c9e-0a4d-4e6f-8b7a-1c2d3e4f5a6b';
const second = '9d8c7b6a-5f4e-4d3c-a2b1-0f9e8d7c6b5a';

// Bug: a link an agent pastes with the hub's origin, or as a bare path, shows no card, or a path
// inside another path wrongly shows one. Tier: High (parser).
test('finds a bare path and a path after an origin, each artifact once, in order', () => {
  const text = `Look at /artifacts/${first}, then http://hub.local:3000/artifacts/${second}. Again /artifacts/${first}.`;
  expect(artifactIdsIn(text)).toEqual([first, second]);
});

test('reads an address inside brackets, quotes and markdown links', () => {
  expect(artifactIdsIn(`(/artifacts/${first}) "/artifacts/${second}"`)).toEqual([first, second]);
  expect(artifactIdsIn(`[the page](https://hub.local/artifacts/${first})`)).toEqual([first]);
});

test('lower-cases the id', () => {
  expect(artifactIdsIn(`/artifacts/${first.toUpperCase()}`)).toEqual([first]);
});

test('ignores a path that is not the hub artifact address', () => {
  expect(artifactIdsIn(`/projects/artifacts/${first}`)).toEqual([]);
  expect(artifactIdsIn(`/artifacts/not-a-uuid`)).toEqual([]);
  expect(artifactIdsIn(`/artifacts/${first}0`)).toEqual([]);
  expect(artifactIdsIn('no link here')).toEqual([]);
});

const board = '0a1b2c3d-1111-4222-8333-444455556666';

// Bug: a board link shows no card, or is taken for an artifact. Tier: High (parser).
test('finds a board link, bare or after the hub origin, each board once', () => {
  expect(
    boardIdsIn(`see /artifacts/boards/${board} and https://hub.local/artifacts/boards/${board}`),
  ).toEqual([board]);
});

test('keeps board links and artifact links apart', () => {
  expect(artifactIdsIn(`/artifacts/boards/${board}`)).toEqual([]);
  expect(boardIdsIn(`/artifacts/${board}`)).toEqual([]);
});
