import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, renderHook, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { ReactElement, ReactNode } from 'react';

import { useInboxSocket } from '../inbox/api/useInboxSocket';
import type { SocketLike, Transport } from '../library/api/http';
import { TransportProvider } from '../library/api/http';
import { cleanupKeys } from './api/cleanups';
import type { NoteCleanupChange } from './api/types';
import { CleanupHarness, fakeCleanupHub } from './testCleanupHub';
import { fakeNotesServer, makeNote } from './testServer';

afterEach(cleanup);

const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();

// Frontend Engineer's always-on notes in ai-hub: 9 x 30 = 270 tokens against a budget of 100
// Note 1 is confirmed 118.5 days ago: the Inbox reads the time to the whole second (useNow), a moment
// behind this seed, so an exact 118 days would read "117 d" until the clock's next 1 s tick.
const seed = (): Array<ReturnType<typeof makeNote>> =>
  Array.from({ length: 9 }, (_, index) =>
    makeNote(index + 1, {
      projectIds: [5],
      title: `Always-on note ${index + 1}`,
      lastConfirmedAt: index === 0 ? daysAgo(118.5) : daysAgo(1),
    }),
  );

const reason = 'Out of date.';
const firstProposal: Array<NoteCleanupChange> = [
  { kind: 'archive', noteId: 1, reason },
  {
    kind: 'merge',
    noteIds: [2, 3],
    title: 'Notes two and three, together',
    readWhen: 'either one applies',
    body: 'One body.',
    trigger: 'ALWAYS',
    share: 'none',
    roleIds: [],
    projectId: 5,
    reason: 'They say one thing twice.',
    headerTokens: 20,
    contentTokens: 50,
  },
  { kind: 'narrow', noteId: 4, trigger: 'RELEVANCE', reason: 'Rarely needed.' },
];
const secondProposal: Array<NoteCleanupChange> = [
  { kind: 'archive', noteId: 5, reason },
  { kind: 'narrow', noteId: 6, trigger: 'RELEVANCE', reason: 'Rarely needed.' },
];
const thirdProposal: Array<NoteCleanupChange> = [{ kind: 'archive', noteId: 7, reason }];

const startName = 'Start a cleanup session for Frontend Engineer in ai-hub';
const runningName = 'Cleanup session running · Open, for Frontend Engineer in ai-hub';

interface Rig {
  readonly user: ReturnType<typeof userEvent.setup>;
  readonly notesServer: ReturnType<typeof fakeNotesServer>;
  readonly hub: ReturnType<typeof fakeCleanupHub>;
}

const openInbox = async (rig: Rig, text: string): Promise<HTMLElement> => {
  render(<CleanupHarness transport={rig.hub.transport} path="/inbox" />);
  const detail = await screen.findByRole('region', { name: 'Selected item' });
  await within(detail).findByText(text);
  return detail;
};

const startFromBanner = async ({ user, hub }: Rig): Promise<void> => {
  const notesPage = render(<CleanupHarness transport={hub.transport} path="/notes" />);
  await user.click(await screen.findByRole('button', { name: startName }));
  const open = await screen.findByRole('link', { name: runningName });
  expect(hub.requests.filter((request) => request.path === '/note-cleanups/start')).toEqual([
    { method: 'POST', path: '/note-cleanups/start', body: { agentId: 1, projectId: 5 } },
  ]);
  expect(open.textContent).toContain('Cleanup session running · Open');
  await user.click(open);
  expect(await screen.findByText('Chat with session session-1')).toBeDefined();
  notesPage.unmount();
};

const readProposal = async (rig: Rig): Promise<HTMLElement> => {
  rig.hub.propose(firstProposal, 'I am 20 tokens over.');
  render(<CleanupHarness transport={rig.hub.transport} path="/inbox" />);
  const row = await screen.findByRole('option', { name: /Notes cleanup.*Frontend Engineer/ });
  expect(within(row).getByText(/3 changes · 120 → 60 of 100 tokens/)).toBeDefined();
  const detail = screen.getByRole('region', { name: 'Selected item' });
  await within(detail).findByText('“I am 20 tokens over.”');
  const archive = within(detail).getByRole('region', { name: 'Archive: Always-on note 1' });
  // the archive block carries the notes list's amber flag, as the mockup draws it (118 d · unconfirmed)
  expect(await within(archive).findByText('118 d · unconfirmed')).toBeDefined();
  const merge = within(detail).getByRole('region', { name: 'Merge: 2 notes into one' });
  expect(within(merge).getAllByText(/Always-on note [23]/)).toHaveLength(2);
  expect(within(merge).getByText('Notes two and three, together')).toBeDefined();
  expect(within(detail).getByRole('region', { name: 'Narrow: Always-on note 4' })).toBeDefined();
  return detail;
};

const approveRefused = async ({ user, notesServer }: Rig, detail: HTMLElement): Promise<void> => {
  notesServer.change(4, { title: 'Always-on note 4, reworded' });
  await user.click(within(detail).getByRole('button', { name: 'Approve' }));
  const refusal = await within(detail).findByRole('alert');
  expect(refusal.textContent).toContain('a note changed since the proposal');
  expect(refusal.textContent).toContain('Always-on note 4, reworded');
  expect(notesServer.notes.get(1)?.archivedAt).toBeNull();
  expect(within(detail).queryByRole('button', { name: 'Approve' })).toBeNull();
  // the buttons are gone: the keyboard focus must not fall to the page
  expect(document.activeElement?.tagName).toBe('H1');
};

const approveWhole = async (rig: Rig): Promise<void> => {
  rig.hub.propose(secondProposal, 'Two more.');
  const detail = await openInbox(rig, '“Two more.”');
  await rig.user.click(within(detail).getByRole('button', { name: 'Approve' }));
  expect(await within(detail).findByText(/The 2 changes were applied/)).toBeDefined();
  const posts = rig.hub.requests.filter((request) => request.method === 'POST');
  expect(posts.at(-1)?.path).toBe('/note-cleanups/2/approve');
  expect(rig.notesServer.notes.get(5)?.archivedAt).not.toBeNull();
  expect(rig.notesServer.notes.get(6)?.trigger).toBe('RELEVANCE');
};

const rejectToChat = async (rig: Rig): Promise<void> => {
  rig.hub.propose(thirdProposal, 'One more.');
  const detail = await openInbox(rig, '“One more.”');
  await rig.user.click(within(detail).getByRole('button', { name: 'Reject' }));
  expect(await screen.findByText('Chat with session session-3')).toBeDefined();
  expect(rig.notesServer.notes.get(7)?.archivedAt).toBeNull();
};

const makeRig = (): Rig => {
  const notesServer = fakeNotesServer(seed(), { hubBudget: 100 });
  return {
    user: userEvent.setup({ delay: null }),
    notesServer,
    hub: fakeCleanupHub(notesServer),
  };
};

// Medium tier (card #239's user flow), the network mocked at the HTTP boundary. Catches: Start that
// sends the wrong agent or project, or leaves the button as it was once a session runs; the running
// button that does not open the session; a proposal that does not reach the Inbox as one item
// listing each archive, merge and narrowing; Approve that sends the wrong call or does not show the
// decision; an approval's 409 that does not name the notes that changed or leaves them unchanged
// claims; Reject that does not open the chat with the cleanup session.
test('the owner starts a cleanup, reads the proposal in the Inbox, is refused once, approves, and rejects another', async () => {
  const rig = makeRig();
  await startFromBanner(rig);
  const detail = await readProposal(rig);
  await approveRefused(rig, detail);
  cleanup();
  await approveWhole(rig);
  cleanup();
  await rejectToChat(rig);
});

// Bug: after a reload the page does not know a session runs, and the second press starts another
// one, or does nothing; the hub's `alreadyRunning` answer must open the session it names. Tier:
// Medium.
test('pressing Start while the hub already runs one opens that session', async () => {
  const { user, hub } = makeRig();
  const running = hub.startRunning();
  render(<CleanupHarness transport={hub.transport} path="/notes" />);
  await user.click(await screen.findByRole('button', { name: startName }));
  expect(await screen.findByText(`Chat with session ${running.sessionId}`)).toBeDefined();
});

// Bug (shipped, fcb0eab): after a socket gap the page kept showing "Cleanup session running" for a
// session whose end the socket missed, and no read clears it. Every open, the first included (a
// session can end before the first socket opens), must forget the held sessions. Tier: Medium (live
// sync of the Inbox and Notes banner).
test('every socket open forgets the sessions held as running, the first and one after a gap', () => {
  const sockets: Array<SocketLike> = [];
  const retries: Array<() => void> = [];
  const realSetTimeout = globalThis.setTimeout;
  // the hook's retry timer is held and fired by hand, so the test waits on no real delay
  globalThis.setTimeout = ((callback: () => void) => {
    retries.push(callback);
    return 0;
  }) as unknown as typeof setTimeout;
  const transport: Transport = {
    fetch: async () => Promise.resolve(new Response('[]', { status: 200 })),
    openSocket: () => {
      const socket: SocketLike = {
        onopen: null,
        onmessage: null,
        onclose: null,
        readyState: 1,
        send: () => undefined,
        close: () => undefined,
      };
      sockets.push(socket);
      return socket;
    },
  };
  const client = new QueryClient();
  const held = { '1/5': { cleanupId: 1, sessionId: 'session-1' } };
  client.setQueryData(cleanupKeys.started, held);
  const wrapper = ({ children }: { readonly children: ReactNode }): ReactElement => (
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>{children}</TransportProvider>
    </QueryClientProvider>
  );
  try {
    renderHook(() => useInboxSocket(), { wrapper });
    sockets[0]?.onopen?.(new Event('open'));
    expect(client.getQueryData(cleanupKeys.started)).toEqual({});
    client.setQueryData(cleanupKeys.started, held);
    sockets[0]?.onclose?.(new CloseEvent('close'));
    retries.at(-1)?.();
    sockets[1]?.onopen?.(new Event('open'));
    expect(client.getQueryData(cleanupKeys.started)).toEqual({});
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
});
