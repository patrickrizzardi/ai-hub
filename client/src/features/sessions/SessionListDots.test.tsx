import { cleanup, render, screen, within } from '@testing-library/react';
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
