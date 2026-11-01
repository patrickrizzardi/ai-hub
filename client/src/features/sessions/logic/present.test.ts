import { expect, test } from 'bun:test';

import { contextLabel, previewOf } from './present';

// Bug: a folded row's preview shows markdown's marks ("## Plan", "- **step**") or a blank first line, so the one line the pane shows reads as noise or nothing. Tier: High (a formatter).
test.each([
  ['empty text', '', ''],
  ['only blank lines', '\n\n  \n', ''],
  ['leading blank lines skipped', '\n\nFirst real line\nsecond', 'First real line'],
  ['heading mark dropped', '## Findings\n\nbody', 'Findings'],
  ['bullet and emphasis dropped', '- **Bold** step with `code`', 'Bold step with code'],
  ['numbered item dropped', '12. Twelfth item', 'Twelfth item'],
  ['quote mark dropped', '> quoted', 'quoted'],
  ['a mark mid-line stays', 'C# and 3. are text here', 'C# and 3. are text here'],
])('previewOf: %s', (_, text, preview) => {
  expect(previewOf(text)).toBe(preview);
});

// Bug: the context figure rounds the share wrongly or prints raw token counts, so the pane and the card disagree with the session list. Tier: High (a formatter).
test.each([
  ['rounds the share', { percent: 61.6, used: 123_456, max: 200_000 }, '62% · 123k / 200k'],
  ['a window not yet filled', { percent: 0, used: 0, max: 1_000_000 }, '0% · 0 / 1000k'],
  ['a small count stays whole', { percent: 0.4, used: 812, max: 200_000 }, '0% · 812 / 200k'],
])('contextLabel: %s', (_, fill, label) => {
  expect(contextLabel(fill)).toBe(label);
});
