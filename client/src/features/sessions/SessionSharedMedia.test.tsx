import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { Transport } from '../library/api/http';
import type { TranscriptEntry } from './api/types';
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

afterEach(cleanup);

const idOf = (tail: number): string => `aaaaaaaa-aaaa-4aaa-8aaa-${String(tail).padStart(12, '0')}`;

const gif = sessionImage(idOf(1), {
  name: 'save-spinner.gif',
  mime: 'image/gif',
  width: 400,
  height: 300,
  path: 'shots/save-spinner.gif',
});
const screenshot = sessionImage(idOf(2), {
  name: 'settings-1280.png',
  path: 'shots/settings-1280.png',
});
const video = sessionFile(idOf(3), {
  name: 'run-limits.webm',
  kind: 'video',
  mime: 'video/webm',
  codec: 'vp9',
  bytes: 12_400_000,
  pages: null,
  source: 'agent',
  path: 'recordings/run-limits.webm',
});
const hevcVideo = sessionFile(idOf(4), {
  name: 'run-limits.mov',
  kind: 'video',
  mime: 'video/quicktime',
  codec: 'hevc',
  bytes: 9_000_000,
  pages: null,
  source: 'agent',
  path: 'recordings/run-limits.mov',
});
const pdf = sessionFile(idOf(5), {
  name: 'settings-review.pdf',
  bytes: 1_258_291,
  pages: 3,
  source: 'agent',
  path: 'docs/settings-review.pdf',
});
const zip = sessionFile(idOf(6), {
  name: 'run-limits-fixtures.zip',
  kind: 'archive',
  mime: 'application/zip',
  bytes: 2_411_724,
  pages: null,
  source: 'agent',
  path: 'exports/run-limits-fixtures.zip',
});
const missing = sessionFile(idOf(7), {
  name: 'notes.txt',
  kind: 'text',
  mime: 'text/plain',
  bytes: 4_000,
  pages: null,
  source: 'agent',
  path: 'notes.txt',
});

let nextIndex = 1;
const shared = (
  tool: 'share_image' | 'share_file',
  path: string,
  entry: TranscriptEntry,
): ReadonlyArray<TranscriptEntry> => {
  const call = `share-${nextIndex}`;
  const first = nextIndex;
  nextIndex += 3;
  return [
    toolUseEntry(first, call, `${tool} ${path}`, `mcp__hub__${tool}`),
    toolResultEntry(first + 1, call, 'Shared.'),
    { ...entry, index: first + 2 },
  ];
};

const refused = (
  tool: 'share_image' | 'share_file',
  label: string,
  output: string,
): ReadonlyArray<TranscriptEntry> => {
  const call = `refused-${nextIndex}`;
  const first = nextIndex;
  nextIndex += 2;
  return [
    toolUseEntry(first, call, label, `mcp__hub__${tool}`),
    toolResultEntry(first + 1, call, output, { ok: false }),
  ];
};

const withStoredFiles =
  (gone: ReadonlySet<string>) =>
  (transport: Transport): Transport => ({
    ...transport,
    fetch: async (input, init) => {
      const asked = /\/media\/files\/([^/?]+)/.exec(input);
      if (asked?.[1] === undefined) {
        return transport.fetch(input, init);
      }
      return new Response(null, { status: gone.has(asked[1]) ? 404 : 206 });
    },
  });

const openChat = (
  transcript: ReadonlyArray<TranscriptEntry>,
  gone: ReadonlySet<string> = new Set(),
): void => {
  const server = fakeSessionsServer({ [rootId]: transcript }, { pageLimit: 40 });
  render(
    <SessionsHarness
      transport={withStoredFiles(gone)(server.transport)}
      entry={`/sessions?id=${rootId}`}
    />,
  );
};

test('Medium: a GIF with no Pause, a video that plays by itself or a PDF and ZIP shown as bare rows: an agent’s GIF pauses and plays again, its video waits for Play, and its PDF says when it cannot be drawn, and its PDF and ZIP open and download', async () => {
  nextIndex = 1;
  const user = userEvent.setup();
  openChat([
    stored(0, 'user', 'Show me the settings work.'),
    ...shared('share_image', gif.path ?? '', { type: 'image', index: 0, image: gif }),
    ...shared('share_file', video.path ?? '', { type: 'file', index: 0, file: video }),
    ...shared('share_file', pdf.path ?? '', { type: 'file', index: 0, file: pdf }),
    ...shared('share_file', zip.path ?? '', { type: 'file', index: 0, file: zip }),
    stored(100, 'assistant', 'All four are above.'),
  ]);

  const animation = (
    await screen.findByRole('button', { name: 'Open save-spinner.gif' })
  ).querySelector('img');
  if (animation === null) {
    throw new Error('no image in the tile');
  }
  fireEvent.load(animation);
  const pause = await screen.findByRole('button', { name: 'Pause save-spinner.gif' });
  await user.click(pause);
  expect(screen.getByRole('button', { name: 'Play save-spinner.gif' })).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Play save-spinner.gif' }));
  expect(screen.getByRole('button', { name: 'Pause save-spinner.gif' })).toBeDefined();

  const player = await screen.findByLabelText('run-limits.webm');
  Object.defineProperty(player, 'duration', { value: 42 });
  Object.defineProperty(player, 'videoWidth', { value: 1280 });
  Object.defineProperty(player, 'videoHeight', { value: 720 });
  fireEvent.loadedMetadata(player);
  expect(await screen.findByRole('button', { name: 'Play run-limits.webm' })).toBeDefined();
  expect(screen.getByText('0:42')).toBeDefined();
  expect(screen.getByText('recordings/run-limits.webm · WebM · 11.8 MB')).toBeDefined();
  expect(player.hasAttribute('controls')).toBe(false);

  const open = screen.getByRole('link', { name: 'Open' });
  expect(open.getAttribute('href')).toBe(`/api/v1/media/files/${pdf.id}`);
  expect(open.getAttribute('target')).toBe('_blank');
  expect(screen.getByText('PDF · 3 pages · 1.2 MB')).toBeDefined();
  expect(await screen.findByText('No preview: this PDF could not be drawn.')).toBeDefined();
  expect(screen.getByRole('link', { name: 'Download settings-review.pdf' })).toBeDefined();

  const chip = screen.getByRole('link', { name: 'Download run-limits-fixtures.zip' });
  expect(chip.getAttribute('href')).toBe(`/api/v1/media/files/${zip.id}`);
  expect(chip.getAttribute('download')).toBe('run-limits-fixtures.zip');
});

test('Medium: a refused or failed share leaving no trace and no retry: a refused share, a failed image, an unplayable video and a missing file each say so where the item would be', async () => {
  nextIndex = 1;
  const user = userEvent.setup();
  openChat(
    [
      stored(0, 'user', 'Show me the settings work.'),
      ...refused(
        'share_image',
        'share_image shots/settings-4k.png',
        'Share refused: settings-4k.png · 14.2 MB. The limit is 10 MB.',
      ),
      ...refused(
        'share_file',
        'share_file tools/setup.exe',
        'Share refused: setup.exe · Only PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), text, video (.mp4, .m4v, .webm, .mov) and archive (.zip, .tar, .gz, .tgz, .bz2, .xz, .7z) files can be shared.',
      ),
      ...shared('share_image', screenshot.path ?? '', {
        type: 'image',
        index: 0,
        image: screenshot,
      }),
      ...shared('share_file', hevcVideo.path ?? '', { type: 'file', index: 0, file: hevcVideo }),
      ...shared('share_file', missing.path ?? '', { type: 'file', index: 0, file: missing }),
      stored(100, 'assistant', 'Done.'),
    ],
    new Set([missing.id]),
  );

  const tooBig = await screen.findByText(/The limit is 10 MB\./);
  expect(tooBig.closest('[role=status]')?.textContent).toContain('settings-4k.png');
  expect(screen.getByText(/was told and can share a smaller one\./)).toBeDefined();
  expect(screen.getByText(/files can be shared\./)).toBeDefined();

  const tile = await screen.findByRole('button', { name: 'Open settings-1280.png' });
  const picture = tile.querySelector('img');
  if (picture === null) {
    throw new Error('no image in the tile');
  }
  fireEvent.error(picture);
  expect(await screen.findByText("Couldn't load settings-1280.png.")).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByRole('button', { name: 'Open settings-1280.png' })).toBeDefined();

  fireEvent.error(await screen.findByLabelText('run-limits.mov'));
  expect(await screen.findByText("This browser can't play run-limits.mov (HEVC).")).toBeDefined();
  expect(screen.getByRole('link', { name: 'Download' }).getAttribute('download')).toBe(
    'run-limits.mov',
  );

  await waitFor(() => expect(screen.getByText('No longer in the hub.')).toBeDefined());
  const row = screen.getByText('No longer in the hub.').closest('li');
  if (row === null) {
    throw new Error('no row');
  }
  expect(within(row).getByRole('button', { name: 'Download unavailable' })).toHaveProperty(
    'disabled',
    true,
  );
});

test('Medium: a deleted video shown as "This browser can’t play" with a dead Download link: it says it is no longer in the hub, as a deleted file row does', async () => {
  nextIndex = 1;
  openChat(
    [
      stored(0, 'user', 'Show me the run.'),
      ...shared('share_file', video.path ?? '', { type: 'file', index: 0, file: video }),
      stored(100, 'assistant', 'Done.'),
    ],
    new Set([video.id]),
  );

  expect(await screen.findByText('No longer in the hub.')).toBeDefined();
  expect(screen.queryByLabelText('run-limits.webm')).toBeNull();
  expect(screen.queryByText(/can't play/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Download unavailable' })).toHaveProperty(
    'disabled',
    true,
  );
});

test('Medium: a deleted PDF kept its "No preview" card with live Open and Download: it says it is no longer in the hub, as a deleted video or file row does', async () => {
  nextIndex = 1;
  openChat(
    [
      stored(0, 'user', 'Show me the review.'),
      ...shared('share_file', pdf.path ?? '', { type: 'file', index: 0, file: pdf }),
      stored(100, 'assistant', 'Done.'),
    ],
    new Set([pdf.id]),
  );

  expect(await screen.findByText('No longer in the hub.')).toBeDefined();
  expect(screen.queryByText(/No preview/)).toBeNull();
  expect(screen.queryByRole('link', { name: 'Open' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'Download settings-review.pdf' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Download unavailable' })).toHaveProperty(
    'disabled',
    true,
  );
});
