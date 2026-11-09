import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { TranscriptEntry, TranscriptMessage } from './api/types';
import {
  fakeSessionsServer,
  rootId,
  sessionImage,
  SessionsHarness,
  stored,
  toolResultEntry,
  toolUseEntry,
} from './testServer';

afterEach(cleanup);

const yours = sessionImage('aaaaaaaa-aaaa-4aaa-8aaa-000000000001', {
  source: 'user',
  name: 'IMG_4471.PNG',
  path: null,
  width: 390,
  height: 844,
  messageId: 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001',
});
const before = sessionImage('aaaaaaaa-aaaa-4aaa-8aaa-000000000002', {
  createdAt: '2026-10-30T12:01:00.000Z',
});
const after = sessionImage('aaaaaaaa-aaaa-4aaa-8aaa-000000000003', {
  name: 'board-after-1440.png',
  path: '.claude/shots/board-after-1440.png',
  createdAt: '2026-10-30T12:01:10.000Z',
});

const transcript: ReadonlyArray<TranscriptEntry> = [
  {
    ...(stored(0, 'user', 'On my phone the cards overlap.') as TranscriptMessage),
    images: [yours],
  },
  toolUseEntry(1, 'share-1', 'share_image .claude/shots/board-before-1440.png', 'share_image'),
  toolResultEntry(2, 'share-1', 'Shared.'),
  { type: 'image', index: 3, image: before },
  { type: 'image', index: 4, image: after },
  stored(5, 'assistant', 'Fixed. Before and after are above.'),
];

// Bug: an attached image never reaches the agent (the send carries no imageIds), a refused file is sent
// anyway or says nothing, or the sent message shows without its image. Tier: Medium (the attach-and-send
// user flow, through the page with the hub mocked at the transport).
test('an attached image uploads, rides in the send, and shows in your bubble; a refused file says why', async () => {
  // a picker set to all files, or a drop, hands over what the accept list would hide
  const user = userEvent.setup({ applyAccept: false });
  const server = fakeSessionsServer();
  const { container } = render(
    <SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />,
  );
  await server.socket.open();
  await screen.findByRole('button', { name: 'Attach images' });
  const picker = container.querySelector<HTMLInputElement>('input[type=file]');
  if (picker === null) {
    throw new Error('no file picker');
  }
  await user.upload(picker, [
    new File([new Uint8Array(2_000)], 'board-desktop.png', { type: 'image/png' }),
    new File([new Uint8Array(10)], 'whiteboard-raw.heic', { type: 'image/heic' }),
  ]);

  const chips = screen.getByRole('list', { name: 'Images to send' });
  expect(within(chips).getByText('HEIC can’t be shown. Use PNG, JPG, GIF or WebP.')).toBeDefined();
  await within(chips).findByText('2 KB · ready');

  await user.click(screen.getByRole('textbox', { name: /^Message/ }));
  await user.paste('Same board on desktop.');
  await user.click(screen.getByRole('button', { name: 'Send' }));

  const send = server.socket.sent.find((frame) => frame['type'] === 'send');
  expect(send).toEqual({
    type: 'send',
    sessionId: rootId,
    text: 'Same board on desktop.',
    imageIds: ['77777777-7777-4777-8777-000000000001'],
  });
  expect(screen.queryByRole('list', { name: 'Images to send' })).toBeNull();
  expect(await screen.findByRole('button', { name: 'Open board-desktop.png' })).toBeDefined();
});

// Bug: the viewer steps through only one message's images, Escape closes from a lightbox opened off the
// grid, the grid's filter shows the wrong sender's images, or the header's count and unseen edge are
// missing. Tier: Medium (the viewer's user flow, with the session's images from the hub).
test('the header opens every image of the session; a tile opens the lightbox, which steps and steps back', async () => {
  const user = userEvent.setup();
  const server = fakeSessionsServer(
    { [rootId]: transcript },
    { pageLimit: 10, images: { [rootId]: [yours, before, after] } },
  );
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);

  // the agent's images sit in its turn with their folder; yours sit in your bubble
  expect(await screen.findByText('2 images in .claude/shots/')).toBeDefined();
  expect(screen.getByRole('button', { name: 'Open IMG_4471.PNG' })).toBeDefined();

  await user.click(
    await screen.findByRole('button', {
      name: 'All 3 images in this session, some not opened yet',
    }),
  );
  const grid = await screen.findByRole('dialog', { name: 'Images in this session' });
  await user.click(within(grid).getByRole('button', { name: /^You/ }));
  expect(within(grid).queryByRole('button', { name: /^Open image 2/ })).toBeNull();
  await user.click(within(grid).getByRole('button', { name: /^All/ }));
  await user.click(within(grid).getByRole('button', { name: /^Open image 2/ }));

  expect(await screen.findByRole('dialog', { name: 'Image 2 of 3' })).toBeDefined();
  await user.keyboard('{ArrowRight}');
  expect(await screen.findByRole('dialog', { name: 'Image 3 of 3' })).toBeDefined();
  // opened from the grid, Escape goes back to it before it closes
  await user.keyboard('{Escape}');
  expect(await screen.findByRole('dialog', { name: 'Images in this session' })).toBeDefined();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.getByRole('button', { name: 'All 3 images in this session' })).toBeDefined();

  // an inline image opens the same viewer at its place in the whole session
  await user.click(screen.getByRole('button', { name: 'Open IMG_4471.PNG' }));
  expect(await screen.findByRole('dialog', { name: 'Image 1 of 3' })).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Jump to message' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});
