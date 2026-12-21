import { expect, test } from 'bun:test';

import type { SessionQuestionView } from '@shared/validation/SessionQuestion';

import { countsAsNew, endIsOwners, flattenEntries } from './rows';
import type { Entry } from './transcript';
import { segmentsOf } from './turns';

const message = (key: string, who: string, midTurn = false): Entry => ({
  kind: 'user',
  key,
  text: `text of ${key}`,
  images: [],
  files: [],
  who,
  whoTip: '',
  undelivered: false,
  midTurn,
});

const reply = (key: string, ...kinds: Array<'final' | 'question' | 'tool'>): Entry => ({
  kind: 'agent',
  key,
  parts: kinds.map((kind, position) => {
    const partKey = `${key}-${position}`;
    if (kind === 'final') {
      return { kind, key: partKey, text: 'All done.' };
    }
    if (kind === 'question') {
      return { kind, key: partKey, question: { id: partKey } as unknown as SessionQuestionView };
    }
    return {
      kind,
      key: partKey,
      call: { id: partKey, name: 'Read', label: 'Read', startedAt: 1, result: null, over: true },
    };
  }),
});

const owner = (key: string, midTurn = false): Entry => message(key, 'You', midTurn);
const hub = (key: string, midTurn = false): Entry => message(key, 'Hub', midTurn);
const agent = (key: string, midTurn = false): Entry =>
  message(key, 'Message from Backend Engineer', midTurn);

test.each([
  { name: 'the owner opens an owner run', entries: [owner('a')], kinds: ['owner'] },
  {
    name: 'the hub opens a hub run',
    entries: [owner('a'), reply('r'), hub('b')],
    kinds: ['owner', 'hub'],
  },
  { name: 'an agent opens a hub run', entries: [agent('a'), reply('r')], kinds: ['hub'] },
  {
    name: 'a hub message sent into the owner turn stays in it',
    entries: [owner('a'), reply('r1'), hub('b', true), reply('r2')],
    kinds: ['owner'],
  },
  {
    name: 'an agent message sent into a hub turn stays in it',
    entries: [hub('a'), reply('r1'), agent('b', true), reply('r2')],
    kinds: ['hub'],
  },
  {
    name: 'the owner typing into a hub turn opens an owner run',
    entries: [hub('a'), reply('r1'), owner('b', true), reply('r2')],
    kinds: ['hub', 'owner'],
  },
  { name: 'a reply before any message is the owner’s', entries: [reply('r')], kinds: ['owner'] },
])(
  'Medium: a hub message read as the owner’s, or a message into a running turn splitting it: $name',
  ({ entries, kinds }) => {
    expect(segmentsOf(entries).map((segment) => segment.kind)).toEqual([...kinds]);
  },
);

const options = { compact: false, openTurns: new Set<string>(), active: false };

test('Medium: the lead’s reply folded into a hub-started turn row, or a hub turn spread over the chat as many rows: a collapsed turn is its row plus its question and text replies, never its tools, and only the row and the question count as new; opened, it lists all its rows', () => {
  const entries = [
    owner('q'),
    reply('mine', 'final'),
    hub('h'),
    reply('turn', 'tool', 'question', 'final'),
  ];
  const keys = (rows: ReturnType<typeof flattenEntries>): Array<string> =>
    rows.map((row) => row.key);

  const folded = flattenEntries(entries, options);
  expect(keys(folded)).toEqual([
    'q',
    'mine/head',
    'mine-0',
    'h/turn',
    'turn/head',
    'turn-1',
    'turn-2',
  ]);
  expect(folded.filter(countsAsNew).map((row) => row.key)).toEqual(['q', 'h/turn', 'turn-1']);
  expect(endIsOwners(folded)).toBe(false);

  const opened = flattenEntries(entries, { ...options, openTurns: new Set(['h/turn']) });
  expect(keys(opened)).toEqual([
    'q',
    'mine/head',
    'mine-0',
    'h/turn',
    'h',
    'turn/head',
    'turn-0',
    'turn-1',
    'turn-2',
  ]);
  expect(endIsOwners(opened)).toBe(false);
  expect(endIsOwners(flattenEntries(entries.slice(0, 2), options))).toBe(true);
});
