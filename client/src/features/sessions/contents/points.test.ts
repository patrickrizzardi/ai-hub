import { expect, test } from 'bun:test';

import type { Row } from '../logic/rows';
import type { Entry, Part } from '../logic/transcript';
import { listRows } from './listRows';
import { contentsPoints, headingsOf } from './points';

// Bug: a "heading" the agent wrote inside a code block (a shell comment, a markdown sample) shows in the
// contents and jumps to a place with no heading; or a real heading is missed or shown with its markup.
// Tier: High (a parser of untrusted text).
test.each([
  { name: 'h1 and h2', text: '# One\ntext\n## Two', want: ['1:One', '2:Two'] },
  { name: 'h3 and deeper are not read', text: '### Three\n#### Four', want: [] },
  { name: 'a hash with no space is not a heading', text: '#hashtag\n##also', want: [] },
  {
    name: 'a heading in a backtick fence is code',
    text: '```sh\n# not a heading\n```\n# Real',
    want: ['1:Real'],
  },
  {
    name: 'a heading in a tilde fence is code',
    text: '~~~\n## nope\n~~~\n## Yes',
    want: ['2:Yes'],
  },
  {
    name: 'a longer fence is not closed by a shorter one',
    text: '````\n```\n# inside\n```\n````\n# out',
    want: ['1:out'],
  },
  {
    name: 'an unclosed fence runs to the end',
    text: '# Before\n```\n# inside',
    want: ['1:Before'],
  },
  {
    name: 'an indented block is code',
    text: '    # code\n   # three spaces is a heading',
    want: ['1:three spaces is a heading'],
  },
  { name: 'a quoted or listed heading is not read', text: '> # quoted\n- # listed', want: [] },
  {
    name: 'closing hashes and inline markup go',
    text: '## **Bold** `code` [link](http://x.y) ##',
    want: ['2:Bold code link'],
  },
  { name: 'a hash inside the words stays', text: '# C# and F#', want: ['1:C# and F#'] },
  { name: 'an empty heading is skipped', text: '#\n# \n## Fine', want: ['2:Fine'] },
])('headings of $name', ({ text, want }) => {
  expect(headingsOf(text).map(({ level, text: words }) => `${level}:${words}`)).toEqual([...want]);
});

const userRow = (key: string, who: string, text: string, sentAt?: number): Row => {
  const entry: Extract<Entry, { kind: 'user' }> = {
    kind: 'user',
    key,
    text,
    images: [],
    files: [],
    who,
    whoTip: '',
    undelivered: false,
    midTurn: false,
    sentAt,
  };
  return { kind: 'user', key, lead: 'entry', ownerTurn: true, entry };
};
const reactionRow = (key: string): Row => {
  const row = userRow(key, 'You', 'The owner reacted 👍 to your message');
  if (row.kind !== 'user') {
    return row;
  }
  const reaction = {
    reactionId: key,
    emoji: '👍',
    removal: false,
    targetKey: 'message:f1',
    label: 'Answer',
  };
  return { ...row, entry: { ...row.entry, reaction } };
};
const partRow = (part: Part): Row => ({
  kind: 'part',
  key: part.key,
  lead: 'part',
  ownerTurn: true,
  part,
});

// Bug: the contents lists another agent's or the hub's message as if you wrote it, lists headings from
// thinking or tool output, or files a heading under the wrong turn.
// Tier: High (decides what the table of contents holds).
test('the contents hold your messages and the h1/h2 of the agent text, each under the turn it follows', () => {
  const rows: ReadonlyArray<Row> = [
    partRow({ kind: 'interim', key: 'a0', text: '## Before you spoke' }),
    userRow('u1', 'You', 'First   question\nover two lines'),
    userRow('hub', 'Hub', '# Nudge from the hub'),
    userRow('peer', 'Message from Tessa', 'A report'),
    partRow({ kind: 'thinking', key: 't1', text: '# thinking' }),
    partRow({ kind: 'final', key: 'f1', text: '# Answer\n## Detail' }),
    userRow('u2', 'You · interrupted the step', 'Stop'),
  ];
  expect(
    contentsPoints(rows, new Map()).map(
      ({ key, kind, text, turn }) => `${key} ${kind} t${turn} ${text}`,
    ),
  ).toEqual([
    'a0#0 h2 t0 Before you spoke',
    'u1 you t1 First question over two lines',
    'f1#0 h1 t1 Answer',
    'f1#1 h2 t1 Detail',
    'u2 you t2 Stop',
  ]);
});

// Bug: the menu's turn lines show "Turn N" when the message carries its own time, or show a time for a
// message the server has not stored yet (a live one has none).
// Tier: Medium (what a reader sees on the menu's group lines).
test('a turn line leads with the time your message was stored, and reads "Turn N" without one', () => {
  const rows: ReadonlyArray<Row> = [
    userRow('u1', 'You', 'Stored', Date.parse('2026-11-30T13:58:00')),
    partRow({ kind: 'final', key: 'f1', text: '## Detail' }),
    userRow('u2', 'You', 'Live, not stored yet'),
  ];
  const lines = listRows(contentsPoints(rows, new Map()), 1)
    .filter((row) => row.type === 'group')
    .map((row) => row.label);
  expect(lines).toEqual(['13:58 · turn 1 · you are here', 'Turn 2']);
});

// Bug: a reaction bubble is listed in the contents as a message you wrote, with the hub's wording.
// Tier: Low-medium (what the contents hold).
test('a reaction is not a point of the contents', () => {
  const rows: ReadonlyArray<Row> = [
    userRow('u1', 'You', 'Question'),
    partRow({ kind: 'final', key: 'f1', text: 'Done' }),
    reactionRow('r1'),
  ];
  expect(contentsPoints(rows, new Map()).map(({ key }) => key)).toEqual(['u1']);
});
