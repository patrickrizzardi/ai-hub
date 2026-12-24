import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, jest, test } from 'bun:test';

import type { SessionFile } from '@shared/validation/SessionFile';

import type { Transport } from '../library/api/http';
import type { TranscriptEntry, TranscriptMessage } from './api/types';
import {
  fakeSessionsServer,
  rootId,
  sessionFile,
  sessionImage,
  SessionsHarness,
  stored,
  toolResultEntry,
  toolUseEntry,
} from './testServer';

afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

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
  await screen.findByRole('button', { name: 'Attach files' });
  const picker = container.querySelector<HTMLInputElement>('input[type=file]');
  if (picker === null) {
    throw new Error('no file picker');
  }
  await user.upload(picker, [
    new File([new Uint8Array(2_000)], 'board-desktop.png', { type: 'image/png' }),
    new File([new Uint8Array(10)], 'whiteboard-raw.heic', { type: 'image/heic' }),
  ]);

  const chips = screen.getByRole('list', { name: 'Files to send' });
  expect(within(chips).getByText('HEIC can’t be attached.')).toBeDefined();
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
    clientId: expect.any(String),
  });
  expect(screen.queryByRole('list', { name: 'Files to send' })).toBeNull();
  expect(await screen.findByRole('button', { name: 'Open board-desktop.png' })).toBeDefined();
});

const withFilesServed = (
  transport: Transport,
  listFails: () => boolean = () => false,
): Transport => ({
  ...transport,
  fetch: async (input, init) => {
    if (/\/media\/files\/[^/?]+/.test(input)) {
      return new Response(null, { status: 206 });
    }
    if (listFails() && input.endsWith(`/sessions/${rootId}/files`)) {
      return new Response('{}', { status: 500 });
    }
    return transport.fetch(input, init);
  },
});

const report = sessionFile('88888888-8888-4888-8888-0000000000c1', {
  source: 'agent',
  name: 'usage-report.pdf',
  path: '/tmp/usage-report.pdf',
  createdAt: '2026-10-30T12:03:00.000Z',
});
const walkthrough = sessionFile('88888888-8888-4888-8888-0000000000c2', {
  source: 'agent',
  kind: 'video',
  mime: 'video/mp4',
  name: 'walkthrough.mp4',
  path: '/tmp/walkthrough.mp4',
  pages: null,
  bytes: 3_400_000,
  createdAt: '2026-10-30T12:02:00.000Z',
});

const openMediaViewer = async (
  user: ReturnType<typeof userEvent.setup>,
  files: Array<SessionFile>,
): Promise<HTMLElement> => {
  const server = fakeSessionsServer(
    { [rootId]: transcript },
    {
      pageLimit: 10,
      images: { [rootId]: [yours, before, after] },
      files: { [rootId]: files },
    },
  );
  render(
    <SessionsHarness
      transport={withFilesServed(server.transport)}
      entry={`/sessions?id=${rootId}`}
    />,
  );
  expect(await screen.findByText('2 images in .claude/shots/')).toBeDefined();
  await user.click(
    await screen.findByRole('button', {
      name: new RegExp(`^All ${3 + files.length} images, videos and files in this session`),
    }),
  );
  return screen.findByRole('dialog', { name: 'Media in this session' });
};

test('Medium: a video or file missing from its filter, or a filter opening the wrong item: the Media viewer lists every image, video and file, filters narrow it, a video plays and a file opens or downloads', async () => {
  const user = userEvent.setup();
  const grid = await openMediaViewer(user, [report, walkthrough]);
  expect(within(grid).getByRole('button', { name: /^All 5/ })).toBeDefined();
  expect(within(grid).getByRole('button', { name: /^Files 1/ })).toBeDefined();

  await user.click(within(grid).getByRole('button', { name: /^You/ }));
  expect(within(grid).queryByRole('button', { name: 'Open board-before-1440.png' })).toBeNull();
  await user.click(within(grid).getByRole('button', { name: /^Video/ }));
  expect(within(grid).getByText('No videos from you in this session.')).toBeDefined();
  await user.click(within(grid).getByRole('button', { name: 'Show videos from everyone' }));
  await user.click(within(grid).getByRole('button', { name: 'Play walkthrough.mp4' }));
  expect(await screen.findByRole('dialog', { name: 'Video 4 of 4' })).toBeDefined();
  expect(screen.getByLabelText('walkthrough.mp4')).toBeDefined();

  await user.keyboard('{Escape}');
  const back = await screen.findByRole('dialog', { name: 'Media in this session' });
  await user.click(within(back).getByRole('button', { name: /^Files/ }));
  const pdf = within(back).getByRole('link', { name: 'Open usage-report.pdf in a new tab' });
  expect(pdf.getAttribute('href')).toBe('/api/v1/media/files/88888888-8888-4888-8888-0000000000c1');
  expect(pdf.getAttribute('target')).toBe('_blank');
  const download = within(back).getByRole('link', { name: 'Download usage-report.pdf' });
  expect(download.getAttribute('download')).toBe('usage-report.pdf');
  await user.click(download);
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(
    screen.getByRole('button', { name: 'All 5 images, videos and files in this session' }),
  ).toBeDefined();
});

test('Medium: the lightbox stepping past a video or stopping at the first message’s images: it steps through every image and video, Escape goes back to the grid, and an inline image opens it at its place', async () => {
  const user = userEvent.setup();
  const grid = await openMediaViewer(user, [walkthrough]);
  await user.click(within(grid).getByRole('button', { name: 'Open board-before-1440.png' }));
  expect(await screen.findByRole('dialog', { name: 'Image 2 of 4' })).toBeDefined();
  await user.keyboard('{ArrowRight}');
  expect(await screen.findByRole('dialog', { name: 'Image 3 of 4' })).toBeDefined();
  await user.keyboard('{ArrowRight}');
  expect(await screen.findByRole('dialog', { name: 'Video 4 of 4' })).toBeDefined();
  await user.keyboard('{Escape}');
  expect(await screen.findByRole('dialog', { name: 'Media in this session' })).toBeDefined();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  await user.click(screen.getByRole('button', { name: 'Open IMG_4471.PNG' }));
  expect(await screen.findByRole('dialog', { name: 'Image 1 of 4' })).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Jump to message' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('Medium: a failed files list leaving Video and Files empty with no word why or no retry: the viewer says so, keeps the images, and a retry brings the files', async () => {
  const user = userEvent.setup();
  const server = fakeSessionsServer(
    { [rootId]: transcript },
    {
      pageLimit: 10,
      images: { [rootId]: [yours, before, after] },
      files: { [rootId]: [report] },
    },
  );
  let filesFail = true;
  const transport = withFilesServed(server.transport, () => filesFail);
  render(<SessionsHarness transport={transport} entry={`/sessions?id=${rootId}`} />);

  await user.click(
    await screen.findByRole('button', { name: /^All 3 images, videos and files in this session/ }),
  );
  const grid = await screen.findByRole('dialog', { name: 'Media in this session' });
  expect(
    await within(grid).findByText(/Couldn’t load this session’s videos and files/),
  ).toBeDefined();
  expect(within(grid).getByRole('button', { name: 'Open board-before-1440.png' })).toBeDefined();
  expect(within(grid).getByRole('button', { name: /^Files \?/ })).toBeDefined();

  filesFail = false;
  await user.click(within(grid).getByRole('button', { name: 'Retry' }));
  expect(await within(grid).findByRole('button', { name: /^Files 1/ })).toBeDefined();
  expect(within(grid).queryByText(/Couldn’t load this session’s videos and files/)).toBeNull();
});

/** Renders the root session, attaches one PNG, waits for it to finish, and sends it with the hub's reply held. */
const sendOneImage = async (): Promise<{
  user: ReturnType<typeof userEvent.setup>;
  server: ReturnType<typeof fakeSessionsServer>;
}> => {
  const user = userEvent.setup();
  const server = fakeSessionsServer();
  const { container } = render(
    <SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />,
  );
  await server.socket.open();
  await screen.findByRole('button', { name: 'Attach files' });
  const picker = container.querySelector<HTMLInputElement>('input[type=file]');
  if (picker === null) {
    throw new Error('no file picker');
  }
  await user.upload(picker, new File([new Uint8Array(2_000)], 'board.png', { type: 'image/png' }));
  await screen.findByText('2 KB · ready');
  server.socket.mute = true;
  await user.click(screen.getByRole('button', { name: 'Send' }));
  expect(screen.queryByRole('list', { name: 'Files to send' })).toBeNull();
  return { user, server };
};
const sentImageId = '77777777-7777-4777-8777-000000000001';

// Bug: the images a refused send gave back are put back in the box again every time the conversation
// mounts (after the New session panel, say), so an image the user removed or resent comes back, and a
// resent one is refused and returns forever. Tier: Medium (the refused-send flow across a remount).
test('a refused send’s images come back to the box once, and not again when the conversation mounts again', async () => {
  const { user, server } = await sendOneImage();
  await server.socket.push({
    type: 'error',
    message: 'The session could not take the message.',
    freedImageIds: [sentImageId],
  });
  const chips = await screen.findByRole('list', { name: 'Files to send' });
  await user.click(within(chips).getByRole('button', { name: 'Remove board.png' }));
  expect(screen.queryByRole('list', { name: 'Files to send' })).toBeNull();

  await user.click(screen.getByRole('button', { name: 'New session' }));
  await user.click(
    within(screen.getByRole('listbox', { name: 'Sessions' })).getByRole('option', {
      name: /Wire session sockets/,
    }),
  );
  await screen.findByRole('button', { name: 'Attach files' });
  expect(screen.queryByRole('list', { name: 'Files to send' })).toBeNull();
});

// Bug: a refusal that comes after the message was handed over (its images went with it) puts them
// back in the box, where sending them again is refused, since the hub never gave them back. Tier: Medium
// (the refused-send flow).
test('a refusal that names no freed images puts nothing back', async () => {
  const { server } = await sendOneImage();
  await server.socket.push({ type: 'error', message: 'The turn failed to start.' });
  expect(await screen.findAllByText('The turn failed to start.')).not.toHaveLength(0);
  expect(screen.queryByRole('list', { name: 'Files to send' })).toBeNull();
});

const tick = async (ms: number): Promise<void> => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
    for (let turn = 0; turn < 6; turn += 1) {
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
      jest.advanceTimersByTime(0);
    }
  });
};

test('Medium: leaving the chat discards a failed upload and a finished unsent image, which would each hold a server slot for a day', async () => {
  const server = fakeSessionsServer();
  const discarded: Array<string> = [];
  const transport: Transport = {
    ...server.transport,
    fetch: async (input, init) => {
      const { pathname } = new URL(input, 'http://localhost');
      if (init?.method === 'PUT' && pathname.endsWith('000000000001/chunk')) {
        throw new TypeError('network down');
      }
      if (init?.method === 'DELETE') {
        discarded.push(pathname);
      }
      return server.transport.fetch(input, init);
    },
  };
  const { container } = render(
    <SessionsHarness transport={transport} entry={`/sessions?id=${rootId}`} />,
  );
  await server.socket.open();
  await screen.findByRole('button', { name: 'Attach files' });
  const picker = container.querySelector<HTMLInputElement>('input[type=file]');
  if (picker === null) {
    throw new Error('no file picker');
  }
  jest.useFakeTimers();
  const user = userEvent.setup({ delay: null, advanceTimers: jest.advanceTimersByTime });
  await user.upload(picker, [
    new File([new Uint8Array(2_000)], 'board.png', { type: 'image/png' }),
    new File([new Uint8Array(2_000)], 'plan.png', { type: 'image/png' }),
  ]);
  await tick(0);
  await tick(1_000);
  await tick(2_000);
  expect(screen.getByText('The upload did not get through.')).toBeDefined();
  expect(screen.getByText('2 KB · ready')).toBeDefined();
  expect(discarded).toEqual([]);

  cleanup();
  await tick(0);

  expect([...discarded].sort()).toEqual([
    '/api/v1/images/77777777-7777-4777-8777-000000000002',
    '/api/v1/uploads/66666666-6666-4666-8666-000000000001',
  ]);
});
