import { describe, expect, test } from 'bun:test';
import { isSingleEmoji } from './Reaction';

describe('isSingleEmoji', () => {
  test.each(['👍', '❤️', '👍🏽', '🇺🇸', '1️⃣', '🧑‍💻', '🎉'])('accepts %s', (emoji) => {
    expect(isSingleEmoji(emoji)).toBe(true);
  });

  test.each([
    ['empty', ''],
    ['a letter', 'a'],
    ['a bare digit', '1'],
    ['two emoji', '👍👍'],
    ['an emoji and a letter', '👍a'],
    ['a letter and an emoji', 'a👍'],
    ['a space', ' '],
    ['one flag half', '🇺'],
    ['one emoji longer than 20 code units', '👨‍👩‍👧‍👦‍👨‍👩‍👧‍👦'],
  ])('rejects %s', (_name, text) => {
    expect(isSingleEmoji(text)).toBe(false);
  });
});
