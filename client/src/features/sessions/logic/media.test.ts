import { expect, test } from 'bun:test';

import type { SessionFile } from '@shared/validation/SessionFile';
import type { SessionImage } from '@shared/validation/SessionImage';

import type { FromFilter, KindFilter } from './media';
import { groupMedia, kindCounts, lightboxItems, mediaSenderName, mergeMedia } from './media';

type Source = 'user' | 'agent' | 'forward';

const sessionId = 's';
const earlierSessionId = 'earlier';

const image = (
  id: string,
  source: Source,
  messageId: string | null,
  createdAt: string,
  forwardedByAgentName: string | null = null,
): SessionImage => ({
  id,
  sessionId,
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

const file = (
  id: string,
  kind: SessionFile['kind'],
  source: Source,
  messageId: string | null,
  createdAt: string,
  forwardedByAgentName: string | null = null,
): SessionFile => ({
  id,
  sessionId,
  name: id,
  kind,
  mime: kind === 'video' ? 'video/mp4' : 'application/pdf',
  bytes: 1,
  pages: null,
  codec: null,
  source,
  path: null,
  messageId,
  forwardedFromFileId: null,
  forwardedBySessionId: null,
  forwardedByAgentName,
  createdAt,
});

const images = [
  image('a', 'user', 'm1', '2026-11-08T21:40:00Z'),
  image('b', 'user', 'm1', '2026-11-08T21:40:00Z'),
  image('d', 'agent', null, '2026-11-08T21:50:00Z'),
];
const files = [
  file('c', 'pdf', 'user', 'm1', '2026-11-08T21:40:00Z'),
  file('e', 'video', 'agent', null, '2026-11-08T21:50:20Z'),
  file('f', 'archive', 'forward', 'm2', '2026-11-08T21:55:00Z', 'Tess'),
];

const shape = (kind: KindFilter, from: FromFilter): Array<Array<string>> =>
  groupMedia(mergeMedia(images, files), kind, from).map((group) =>
    group.items.map((held) => `${held.item.id}${held.lightboxIndex ?? '-'}`),
  );

// Bug: a file sorts apart from the images of its own message, or a tie in time reorders on every
// load, so a message's picture and its PDF split under two headings. Tier: High (the merge and the
// grouping feed the viewer's index).
test('images and files of one message sit under one heading, in send order', () => {
  expect(mergeMedia(images, files).map((item) => item.id)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  expect(shape('all', 'all')).toEqual([['a0', 'b1', 'c-'], ['d2', 'e3'], ['f-']]);
});

// Bug: a tile opens the wrong item once a kind filter hides some (the index must stay the
// session-wide place among images and videos), or a file is given a place in the lightbox.
// Tier: High (the grouping feeds the viewer's index).
test('a kind or sender filter keeps each item’s place among every image and video of the session', () => {
  expect(lightboxItems(mergeMedia(images, files)).map((item) => item.id)).toEqual([
    'a',
    'b',
    'd',
    'e',
  ]);
  expect(shape('video', 'all')).toEqual([['e3']]);
  expect(shape('file', 'all')).toEqual([['c-'], ['f-']]);
  expect(shape('image', 'agents')).toEqual([['d2']]);
  expect(shape('all', 'you')).toEqual([['a0', 'b1', 'c-']]);
});

// Bug: a forwarded file or image is filed under You or the session's own agent, an agent's file
// from an earlier session of the hand-off chain is named for the current agent or joined to the
// current agent's heading, or the counts ignore the From choice so a segment says 3 and shows 0.
// Tier: High (counts and grouping decide what the viewer shows).
test('a forward belongs to Agents, a chain agent is named by its own session; counts follow the From choice', () => {
  const earlierShare: SessionFile = {
    ...file('g', 'pdf', 'agent', null, '2026-11-08T21:50:30Z'),
    sessionId: earlierSessionId,
  };
  const merged = mergeMedia(images, [...files, earlierShare]);
  const groups = groupMedia(merged, 'all', 'agents');
  const named = groups.map((group) =>
    mediaSenderName(group, 'Mia', (id) => (id === earlierSessionId ? 'Rex' : null)),
  );
  expect(named).toEqual(['Mia', 'Rex', 'Tess']);
  expect(kindCounts(mergeMedia(images, files), 'all')).toEqual({
    all: 6,
    image: 3,
    video: 1,
    file: 2,
  });
  expect(kindCounts(mergeMedia(images, files), 'you')).toEqual({
    all: 3,
    image: 2,
    video: 0,
    file: 1,
  });
  expect(kindCounts(mergeMedia(images, files), 'agents')).toEqual({
    all: 3,
    image: 1,
    video: 1,
    file: 1,
  });
});

// Bug: a kind filter hiding the picture between two files of one message split them under two
// headings, so the sender and time repeated. Tier: High (the grouping feeds the viewer's index).
test('a filter hiding an item between two of one message keeps them under one heading', () => {
  const sent = [
    image('p', 'user', 'm1', '2026-11-08T21:40:00Z'),
    image('r', 'user', 'm1', '2026-11-08T21:40:02Z'),
  ];
  const attached = [
    file('q', 'pdf', 'user', 'm1', '2026-11-08T21:40:01Z'),
    file('s', 'archive', 'user', 'm1', '2026-11-08T21:40:03Z'),
  ];
  expect(
    groupMedia(mergeMedia(sent, attached), 'file', 'all').map((group) =>
      group.items.map((held) => held.item.id),
    ),
  ).toEqual([['q', 's']]);
});
