import { expect, test } from 'bun:test';

import { recentEmoji, searchEmoji, withRecent } from './emojiSearch';

test('a search finds emoji by the start of every word', () => {
  expect(searchEmoji('thumbs').map((item) => item.char)).toContain('👍');
  expect(searchEmoji('thu up').map((item) => item.char)).toContain('👍');
});

test('a search that names nothing finds nothing', () => {
  expect(searchEmoji('   ')).toEqual([]);
  expect(searchEmoji('zzzzqx')).toEqual([]);
});

test('Recent keeps the newest first, once each, and at most eight', () => {
  const picks = ['👍', '🎉', '😂', '🙏', '👀', '🤔', '👎', '❤️', '😀'];
  const recent = picks.reduce<ReadonlyArray<string>>(withRecent, []);
  expect(recent).toHaveLength(8);
  expect(recent[0]).toBe('😀');
  expect(withRecent(recent, '🎉')[0]).toBe('🎉');
  expect(withRecent(recent, '🎉').filter((char) => char === '🎉')).toHaveLength(1);
});

test('Recent names only emoji the picker knows', () => {
  expect(recentEmoji(['👍', 'not an emoji']).map((item) => item.char)).toEqual(['👍']);
});
