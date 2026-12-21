import { expect, test } from 'bun:test';

import { parseProofPlaybackRate } from './proofPlaybackRate';

test.each([
  ['nothing stored', null, 1],
  ['1.5x', '1.5', 1.5],
  ['2x', '2', 2],
  ['the slowest the browser allows', '0.0625', 0.0625],
  ['the fastest the browser allows', '16', 16],
  ['empty text', '', 1],
  ['blank text', ' ', 1],
  ['not a number', 'fast', 1],
  ['zero', '0', 1],
  ['negative', '-1.5', 1],
  ['below the browser’s range', '0.05', 1],
  ['above the browser’s range', '16.5', 1],
  ['infinity', 'Infinity', 1],
  ['not a number value', 'NaN', 1],
  ['hex that reads as a number', '0x10', 1],
  ['padded number', ' 1.5 ', 1],
])('High: garbage stored speed breaks playback — reads %s as %p', (_name, stored, expected) => {
  expect(parseProofPlaybackRate(stored)).toBe(expected);
});
