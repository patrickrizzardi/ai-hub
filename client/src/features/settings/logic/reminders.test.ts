import { expect, test } from 'bun:test';

import { parseSize, reminderExample, sizeLabel } from './reminders';

test.each([
  ['300000', 300_000],
  ['300,000', 300_000],
  [' 300k ', 300_000],
  ['300K', 300_000],
  ['1M', 1_000_000],
  ['1,000k', 1_000_000],
  ['0', 0],
  ['', null],
  ['abc', null],
  ['1.5M', null],
  ['-5', null],
  ['300 000', null],
  ['k', null],
  ['300kk', null],
])('the size "%s" means %p', (typed, tokens) => {
  expect(parseSize(typed)).toBe(tokens);
});

test.each([
  [300_000, '300k'],
  [1_000_000, '1M'],
  [450_500, '450,500'],
  [1_100_000, '1100k'],
])('%p tokens read as %s', (tokens, text) => {
  expect(sizeLabel(tokens)).toBe(text);
});

test.each([
  [[300_000, 500_000], 100_000, '300k, 500k, 600k, 700k, 800k…'],
  [[300_000, 500_000], 0, '300k, 500k, then no more'],
  [[], 100_000, 'no reminders are sent'],
  [[50_000], 70_000, '50k, 120k, 190k, 260k…'],
])('sizes %p then every %p add up to: %s', (levels, every, example) => {
  expect(reminderExample(levels, every)).toBe(example);
});
