import { expect, test } from 'bun:test';

import type { SessionImage } from '@shared/validation/SessionImage';

import type { ViewerAction, ViewerState } from './viewer';
import { groupImages, groupSenderName, viewerStep, withImage } from './viewer';

const lightbox: ViewerState = { view: 'lightbox', index: 1, filter: 'all', fromGrid: false };

// Bug: Escape closes the viewer from full screen or from a lightbox opened off the grid instead of going
// back a level, the arrows step past the first or last image, or F turns the grid into a broken full
// screen. Tier: High (state machine).
test.each<{ name: string; from: ViewerState | null; action: ViewerAction; to: ViewerState | null }>(
  [
    {
      name: 'Escape leaves full screen for the lightbox',
      from: { ...lightbox, view: 'full' },
      action: { type: 'escape' },
      to: lightbox,
    },
    {
      name: 'Escape takes a lightbox opened from the grid back to the grid',
      from: { ...lightbox, fromGrid: true },
      action: { type: 'escape' },
      to: { ...lightbox, view: 'grid' },
    },
    {
      name: 'Escape closes a lightbox opened inline',
      from: lightbox,
      action: { type: 'escape' },
      to: null,
    },
    {
      name: 'a tile opens the lightbox remembering the grid',
      from: { ...lightbox, view: 'grid', filter: 'you' },
      action: { type: 'open', index: 2 },
      to: { view: 'lightbox', index: 2, filter: 'you', fromGrid: true },
    },
    {
      name: 'the last image does not step on',
      from: { ...lightbox, index: 2 },
      action: { type: 'step', by: 1 },
      to: { ...lightbox, index: 2 },
    },
    {
      name: 'the first image does not step back',
      from: { ...lightbox, index: 0 },
      action: { type: 'step', by: -1 },
      to: { ...lightbox, index: 0 },
    },
    {
      name: 'F does nothing on the grid',
      from: { ...lightbox, view: 'grid' },
      action: { type: 'full' },
      to: { ...lightbox, view: 'grid' },
    },
    {
      name: 'an open past the end lands on the last image',
      from: null,
      action: { type: 'open', index: 9 },
      to: { ...lightbox, index: 2 },
    },
  ],
)('$name', ({ from, action, to }) => {
  expect(viewerStep(from, action, 3)).toEqual(to);
});

const image = (
  id: string,
  source: 'user' | 'agent' | 'forward',
  messageId: string | null,
  createdAt: string,
  forwardedByAgentName: string | null = null,
): SessionImage => ({
  id,
  sessionId: 's',
  source,
  name: id,
  mime: 'image/png',
  bytes: 1,
  width: 1,
  height: 1,
  path: null,
  messageId,
  forwardedFromImageId: null,
  forwardedBySessionId: null,
  forwardedByAgentName,
  createdAt,
});

// Bug: the grid opens a tile at the wrong image once a filter hides some (the index must stay the
// session-wide one), or puts two senders' images under one heading. Tier: High (the grouping feeds the
// viewer's index).
test('the grid groups by message and sender, keeping each image’s place in the whole session', () => {
  const images = [
    image('a', 'user', 'm1', '2026-11-08T21:40:00Z'),
    image('b', 'user', 'm1', '2026-11-08T21:40:00Z'),
    image('c', 'agent', 'm2', '2026-11-08T21:43:00Z'),
    image('d', 'agent', 'm3', '2026-11-08T21:43:20Z'),
    image('e', 'user', 'm4', '2026-11-08T21:50:00Z'),
  ];
  const shape = (filter: 'all' | 'you' | 'agents'): Array<Array<string>> =>
    groupImages(images, filter).map((group) =>
      group.images.map((held) => `${held.image.id}${held.index}`),
    );
  expect(shape('all')).toEqual([['a0', 'b1'], ['c2', 'd3'], ['e4']]);
  expect(shape('you')).toEqual([['a0', 'b1'], ['e4']]);
});

// Bug: a forwarded image is filed under You, or under the session's own agent, or two forwarding
// agents' images within a minute share one heading. Tier: High (the grouping feeds the viewer's index).
test('a forward belongs to the Agents filter and is grouped and named by the agent that sent it', () => {
  const images = [
    image('a', 'user', 'm1', '2026-11-08T21:40:00Z'),
    image('b', 'forward', 'm2', '2026-11-08T21:41:00Z', 'Tess'),
    image('c', 'forward', 'm3', '2026-11-08T21:41:10Z', 'Rex'),
    image('d', 'agent', 'm4', '2026-11-08T21:50:00Z'),
  ];
  const shape = (filter: 'all' | 'you' | 'agents'): Array<Array<string>> =>
    groupImages(images, filter).map((group) =>
      group.images.map((held) => `${held.image.id}${held.index}`),
    );
  expect(shape('all')).toEqual([['a0'], ['b1'], ['c2'], ['d3']]);
  expect(shape('you')).toEqual([['a0']]);
  expect(shape('agents')).toEqual([['b1'], ['c2'], ['d3']]);
  expect(groupImages(images, 'all').map((group) => groupSenderName(group, 'Mia'))).toEqual([
    'Mia',
    'Tess',
    'Rex',
    'Mia',
  ]);
});

test.each<{ name: string; id: string; createdAt: string; order: Array<string> }>([
  {
    name: 'an older image goes before newer ones',
    id: 'b',
    createdAt: '2026-10-30T12:00:30.000Z',
    order: ['a', 'b', 'c'],
  },
  {
    name: 'a newer image goes last',
    id: 'b',
    createdAt: '2026-10-30T12:05:00.000Z',
    order: ['a', 'c', 'b'],
  },
  {
    name: 'an equal time breaks by id',
    id: 'b',
    createdAt: '2026-10-30T12:01:00.000Z',
    order: ['a', 'b', 'c'],
  },
  {
    name: 'an image held already is replaced where it is',
    id: 'c',
    createdAt: '2026-10-30T12:01:00.000Z',
    order: ['a', 'c'],
  },
])(
  'Medium: the gallery order jumps after a reconnect if an image an event brings is appended: $name',
  ({ id, createdAt, order }) => {
    const held = [
      image('a', 'agent', null, '2026-10-30T12:00:00.000Z'),
      image('c', 'agent', null, '2026-10-30T12:01:00.000Z'),
    ];
    expect(withImage(held, image(id, 'agent', null, createdAt)).map((one) => one.id)).toEqual(
      order,
    );
  },
);
