import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { fakeSessionsServer, rootId, sessionEntry, SessionsHarness } from './testServer';

afterEach(cleanup);

const heldBy = { owner: true, agentId: null, agentHold: false };

// Chief paused a session and its row dot stayed grey, the same as an idle one. A paused session and a
// stopped one are idle with a hold, so the row read the hold from neither. Tier: Medium (the list is
// where the owner sees which sessions are held).
test('a paused row and a stopped row each name their own state; a killed one stays idle', async () => {
  const pausedId = '00000000-0000-4000-8000-0000000000b1';
  const stoppedId = '00000000-0000-4000-8000-0000000000b2';
  const killedId = '00000000-0000-4000-8000-0000000000b3';
  const server = fakeSessionsServer(
    {},
    {
      topLevelAnswersEvery: true,
      others: [
        sessionEntry(pausedId, {
          title: 'Paused review',
          state: 'idle',
          lastOutcome: 'finished',
          pause: 'paused',
          hold: { ...heldBy, stopped: false },
        }),
        sessionEntry(stoppedId, {
          title: 'Stopped migration',
          state: 'idle',
          lastOutcome: 'stopped',
          pause: 'paused',
          hold: { ...heldBy, stopped: true },
        }),
        sessionEntry(killedId, {
          title: 'Killed crawler',
          state: 'idle',
          lastOutcome: 'interrupted',
        }),
      ],
    },
  );
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);

  const list = await screen.findByRole('listbox', { name: 'Sessions' });
  const dotOf = (title: RegExp): string =>
    within(within(list).getByRole('option', { name: title }))
      .getByRole('img')
      .getAttribute('aria-label') ?? '';
  expect(dotOf(/Paused review/)).toBe('paused');
  expect(dotOf(/Stopped migration/)).toBe('stopped');
  expect(dotOf(/Killed crawler/)).toBe('idle');
  expect(dotOf(/Wire session sockets/)).toBe('running');
});

// Bug: a session waiting on Chief, or idle with an agent running below it, shows a still grey dot and
// reads Idle, though it is not idle. The dot and the Live and Idle filters read the server's `active`.
// Tier: Medium (the list is where the owner sees which sessions want attention).
test('a session waiting on Chief or with a running agent glows and is not Idle; a finished one is Idle', async () => {
  const askedId = '00000000-0000-4000-8000-0000000000c1';
  const repliedId = '00000000-0000-4000-8000-0000000000c2';
  const unreadId = '00000000-0000-4000-8000-0000000000c3';
  const parentId = '00000000-0000-4000-8000-0000000000c4';
  const doneId = '00000000-0000-4000-8000-0000000000c5';
  const idleSession = { state: 'idle', lastOutcome: 'finished' } as const;
  const server = fakeSessionsServer(
    {},
    {
      topLevelAnswersEvery: true,
      others: [
        sessionEntry(askedId, { ...idleSession, title: 'Asked a question', ownerWait: 'question' }),
        sessionEntry(repliedId, {
          ...idleSession,
          title: 'Replied with a question',
          ownerWait: 'reply',
        }),
        sessionEntry(unreadId, { ...idleSession, title: 'Unread reply', ownerWait: 'unknown' }),
        sessionEntry(parentId, { ...idleSession, title: 'Lead with a child', agentsRunning: 1 }),
        sessionEntry(doneId, { ...idleSession, title: 'Finished work' }),
      ],
    },
  );
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);

  const list = await screen.findByRole('listbox', { name: 'Sessions' });
  const dotOf = (title: RegExp): string =>
    within(within(list).getByRole('option', { name: title }))
      .getByRole('img')
      .getAttribute('aria-label') ?? '';
  await within(list).findByRole('option', { name: /Finished work/ });
  expect(dotOf(/Asked a question/)).toBe('waiting for an answer');
  expect(dotOf(/Replied with a question/)).toBe('waiting for an answer');
  expect(dotOf(/Unread reply/)).toBe('waiting for an answer');
  expect(dotOf(/Lead with a child/)).toBe('agents under it are running');
  expect(dotOf(/Finished work/)).toBe('idle');

  const filters = screen.getByRole('group', { name: 'Filter sessions' });
  await userEvent.click(within(filters).getByRole('button', { name: /^Idle/ }));
  const idle = within(list)
    .getAllByRole('option')
    .map((row) => row.textContent);
  expect(idle).toHaveLength(1);
  expect(idle[0]).toContain('Finished work');
});
