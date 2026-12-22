import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { FILE_MIMES } from '@shared/validation/SessionFile';

import type { TranscriptMessage } from './api/types';
import { fakeSessionsServer, rootId, sessionFile, SessionsHarness, stored } from './testServer';

afterEach(cleanup);

const pdfId = '88888888-8888-4888-8888-000000000001';
const docxId = '88888888-8888-4888-8888-000000000002';

/** The root session open, the socket up, and the picker set to take everything a drop would. */
const openRoot = async (
  server = fakeSessionsServer(),
): Promise<{
  user: ReturnType<typeof userEvent.setup>;
  server: ReturnType<typeof fakeSessionsServer>;
  attach: (...files: Array<File>) => Promise<void>;
}> => {
  const user = userEvent.setup({ applyAccept: false });
  const { container } = render(
    <SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />,
  );
  await server.socket.open();
  await screen.findByRole('button', { name: 'Attach files' });
  const picker = container.querySelector<HTMLInputElement>('input[type=file]');
  if (picker === null) {
    throw new Error('no file picker');
  }
  return { user, server, attach: async (...files) => user.upload(picker, files) };
};

// Bug: a non-image file is refused at the chip as if it were an image, never reaches the send (no
// fileIds), or the sent message shows no row for it, or a PDF row downloads instead of opening in a
// tab / an Office row opens a tab that cannot show it. Tier: Medium (the attach-and-send user flow,
// through the page with the hub mocked at the transport).
test('PDFs and Office files attach beside images, ride in the send, and open or download from your bubble', async () => {
  const { user, server, attach } = await openRoot();
  await attach(
    new File([new Uint8Array(2_000)], 'board-desktop.png', { type: 'image/png' }),
    new File([new Uint8Array(3_000)], 'Q3-vendor-contract-signed-final.pdf', {
      type: 'application/pdf',
    }),
    new File([new Uint8Array(4_000)], 'onboarding-notes.docx', { type: '' }),
    new File([new Uint8Array(5)], 'repo-snapshot.zip', { type: 'application/zip' }),
  );

  const chips = screen.getByRole('list', { name: 'Files to send' });
  expect(within(chips).getByText('ZIP can’t be attached.')).toBeDefined();
  // one line lists what can be attached, while a refused type is in the box
  expect(screen.getByText(/You can attach images, PDFs, text and code files/)).toBeDefined();
  await within(chips).findByText('3 KB · ready');
  expect(within(chips).getByText('2 KB · ready')).toBeDefined();
  expect(within(chips).getByText('4 KB · ready')).toBeDefined();

  await user.click(screen.getByRole('textbox', { name: /^Message/ }));
  await user.paste('Does the November overage match clause 7.2?');
  await user.click(screen.getByRole('button', { name: 'Send' }));

  const send = server.socket.sent.find((frame) => frame['type'] === 'send');
  expect(send).toEqual({
    type: 'send',
    sessionId: rootId,
    text: 'Does the November overage match clause 7.2?',
    imageIds: ['77777777-7777-4777-8777-000000000001'],
    fileIds: ['88888888-8888-4888-8888-000000000002', '88888888-8888-4888-8888-000000000003'],
    clientId: expect.any(String),
  });
  expect(screen.queryByRole('list', { name: 'Files to send' })).toBeNull();
  expect(screen.queryByText(/You can attach images, PDFs/)).toBeNull();

  const rows = await screen.findByRole('list', { name: 'Files' });
  const pdf = within(rows).getByRole('link', { name: /^Q3-vendor-contract-signed-final\.pdf/ });
  expect(pdf.getAttribute('href')).toBe('/api/v1/media/files/88888888-8888-4888-8888-000000000002');
  // a PDF opens in a new tab, where the browser shows it
  expect(pdf.getAttribute('target')).toBe('_blank');
  expect(within(pdf).getByText('PDF · 3 KB')).toBeDefined();
  // a Word file has no browser view: its row downloads under its own name
  const docx = within(rows).getByRole('link', { name: /^onboarding-notes\.docx/ });
  expect(docx.getAttribute('target')).toBeNull();
  expect(docx.getAttribute('download')).toBe('onboarding-notes.docx');
  expect(within(docx).getByText('Word document · 4 KB')).toBeDefined();
  expect(
    within(rows)
      .getByRole('link', { name: 'Download onboarding-notes.docx' })
      .getAttribute('download'),
  ).toBe('onboarding-notes.docx');
});

// Bug: after a reload the files of a sent message are gone from its bubble (the transcript's `files`
// are not read), or are listed in the wrong order. Tier: Medium (the reload half of the same flow).
test('a reloaded message shows its files, in the order they were attached, with name, type and size', async () => {
  const pdf = sessionFile(pdfId, { messageId: 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001' });
  const sheet = sessionFile(docxId, {
    name: 'usage-export-nov.csv',
    kind: 'text',
    mime: FILE_MIMES.text,
    bytes: 319_488,
    pages: null,
    messageId: 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001',
  });
  const server = fakeSessionsServer({
    [rootId]: [
      { ...(stored(0, 'user', '') as TranscriptMessage), files: [pdf, sheet] },
      stored(1, 'assistant', 'No. The invoice line is $4,120.00.'),
    ],
  });
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);

  const rows = await screen.findByRole('list', { name: 'Files' });
  const [first, second] = within(rows).getAllByRole('listitem');
  if (first === undefined || second === undefined) {
    throw new Error('expected two file rows');
  }
  expect(within(first).getByText('Q3-vendor-contract-signed-final.pdf')).toBeDefined();
  expect(within(first).getByText('PDF · 2.4 MB')).toBeDefined();
  expect(within(second).getByText('usage-export-nov.csv')).toBeDefined();
  expect(within(second).getByText('CSV · 312 KB')).toBeDefined();
  // text opens in a tab too
  expect(
    within(second)
      .getByRole('link', { name: /^usage-export-nov\.csv/ })
      .getAttribute('target'),
  ).toBe('_blank');
});

// Bug: the cap of eight counts images and files apart, so a ninth attachment goes up and the hub
// refuses the whole send. Tier: Medium (the cap's user-visible notice).
test('a ninth attachment is turned away with the notice, images and files counted together', async () => {
  const { attach } = await openRoot();
  await attach(
    ...Array.from({ length: 9 }, (_, at) =>
      at % 2 === 0
        ? new File([new Uint8Array(100)], `page-${at}.png`, { type: 'image/png' })
        : new File([new Uint8Array(100)], `notes-${at}.md`, { type: '' }),
    ),
  );
  expect(
    await screen.findByText('8 attachments per message. Send these, then add more.'),
  ).toBeDefined();
  expect(
    within(screen.getByRole('list', { name: 'Files to send' })).getAllByRole('listitem'),
  ).toHaveLength(8);
});

// Bug: the files a refused send gave back are lost (only images are restored), so the owner must
// pick and upload them again. Tier: Medium (the refused-send flow).
test('a refused send gives its files back to the box', async () => {
  const { user, server, attach } = await openRoot();
  await attach(new File([new Uint8Array(3_000)], 'runbook.md', { type: '' }));
  await screen.findByText('3 KB · ready');
  server.socket.mute = true;
  await user.click(screen.getByRole('button', { name: 'Send' }));
  expect(screen.queryByRole('list', { name: 'Files to send' })).toBeNull();
  await server.socket.push({
    type: 'error',
    message: 'The session could not take the message.',
    freedFileIds: ['88888888-8888-4888-8888-000000000001'],
  });
  const chips = await screen.findByRole('list', { name: 'Files to send' });
  expect(within(chips).getByText('runbook.md')).toBeDefined();
  expect(within(chips).getByText('3 KB · ready')).toBeDefined();
});
