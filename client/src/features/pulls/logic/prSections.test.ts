import { expect, test } from 'bun:test';

import { prSectionsOf } from './prSections';

// Bug: a section's text runs into the next heading, a '#' line inside a code fence ends it, or a
// body with other headings is shown whole instead of as its Summary and Testing sections.
test('High: a parser picks the Summary and Testing sections of a PR body and nothing else', () => {
  const body = [
    '## Summary',
    'Adds the freeze.',
    '',
    '### Detail',
    'Two files.',
    '## Testing',
    '```sh',
    '# run it',
    'bun test',
    '```',
    '## Notes',
    'Not shown.',
  ].join('\n');
  expect(prSectionsOf(body)).toEqual([
    { title: 'Summary', markdown: 'Adds the freeze.\n\n### Detail\nTwo files.' },
    { title: 'Testing', markdown: '```sh\n# run it\nbun test\n```' },
  ]);
  expect(prSectionsOf('Just a sentence, no headings.')).toEqual([]);
  expect(
    prSectionsOf('## Test plan\n- ran it\n## Summary\nDone.').map(({ title }) => title),
  ).toEqual(['Summary', 'Testing']);
});

// Bug: the heading pattern backtracks cubically on a heading line with long whitespace, so one
// PR body written by anyone freezes the tab of whoever opens the proof page.
test('High: a heading line padded with whitespace is parsed in bounded time', () => {
  const started = performance.now();
  prSectionsOf(`## a${' '.repeat(3000)}b`);
  expect(performance.now() - started).toBeLessThan(2000);
});
