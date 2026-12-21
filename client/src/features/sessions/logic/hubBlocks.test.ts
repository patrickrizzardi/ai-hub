import { expect, test } from 'bun:test';

import { splitHubBlocks } from './hubBlocks';

const notes = '<shared_notes>\nThe hub added these notes.\n\n### A note\n\nBody.\n</shared_notes>';
const rules = '<rules>\nThe hub added these rules.\n\n### One rule\n</rules>';

test.each([
  {
    name: 'the words before one appended block are the typed ones',
    text: `no not hub started turns.\n\n${notes}`,
    typed: 'no not hub started turns.',
    tags: ['shared_notes'],
  },
  {
    name: 'every block of a chain the hub appended folds, in order',
    text: `go\n\n${rules}\n\n${notes}\n\n<library-update>\nA rule changed.\n</library-update>`,
    typed: 'go',
    tags: ['rules', 'shared_notes', 'library-update'],
  },
  {
    name: 'a message that is only hub blocks has no typed words',
    text: notes,
    typed: '',
    tags: ['shared_notes'],
  },
  {
    name: 'a tag the owner typed in the middle of his words is his own',
    text: `explain <rules> and <notes>\nin a paragraph\n\n<notes>\nquoted\n</notes>\n\nthen more words`,
    typed: `explain <rules> and <notes>\nin a paragraph\n\n<notes>\nquoted\n</notes>\n\nthen more words`,
    tags: [],
  },
  {
    name: 'a tag name the hub does not use is not a hub block',
    text: `hi\n\n<my-tag>\nx\n</my-tag>`,
    typed: `hi\n\n<my-tag>\nx\n</my-tag>`,
    tags: [],
  },
  {
    name: 'an unclosed block is left as typed',
    text: `hi\n\n<shared_notes>\nnever closed`,
    typed: `hi\n\n<shared_notes>\nnever closed`,
    tags: [],
  },
])(
  'Medium: the hub’s appended blocks shown as the owner’s words, or his own words folded away: $name',
  ({ text, typed, tags }) => {
    const split = splitHubBlocks(text);
    expect(split.typed).toBe(typed);
    expect(split.blocks.map((block) => block.tag)).toEqual([...tags]);
  },
);
