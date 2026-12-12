import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, spyOn, test } from 'bun:test';

import { artifactFrame, artifactRow } from '../artifacts/testRows';
import { childId, fakeSessionsServer, rootId, SessionsHarness } from './testServer';

afterEach(cleanup);

const ids = {
  own: '0b0f1d6e-1111-4a11-8a11-000000000011',
  child: '0b0f1d6e-1111-4a11-8a11-000000000012',
  live: '0b0f1d6e-1111-4a11-8a11-000000000013',
  stranger: '0b0f1d6e-1111-4a11-8a11-000000000014',
};
const unrelatedSessionId = '99999999-9999-4999-8999-999999999999';

// Medium tier (the header's Artifacts button). Catches: a count that is not the list's length, a
// list that holds only the session's own artifacts and not those of the agents below it, a row
// that opens nothing, a pushed artifact of an agent in the tree that does not appear, and one made
// outside the tree that does.
test('the Artifacts button counts the tree’s artifacts, opens one, and takes a live one from the tree only', async () => {
  const user = userEvent.setup();
  const server = fakeSessionsServer(
    {},
    {
      artifacts: {
        [rootId]: [
          artifactRow(ids.child, 'Seccomp report', {
            createdBySessionId: childId,
            createdByAgentId: 2,
            kinds: ['markdown'],
            updatedAt: '2026-11-30T11:00:00.000Z',
          }),
          artifactRow(ids.own, 'Session plan', { createdBySessionId: rootId }),
        ],
      },
    },
  );
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  await server.socket.open();

  const button = await screen.findByRole('button', {
    name: 'All 2 artifacts made in this session',
  });
  expect(button.textContent).toContain('Artifacts');
  await user.click(button);
  const menu = await screen.findByRole('menu', { name: 'Artifacts of this session' });
  const rows = within(menu).getAllByRole('menuitem');
  expect(rows.map((row) => row.textContent)).toEqual([
    expect.stringContaining('Seccomp report'),
    expect.stringContaining('Session plan'),
  ]);
  // who made it, and what kind
  expect(rows[0]?.textContent).toContain('recon');
  expect(rows[0]?.textContent).toContain('Markdown');
  await user.keyboard('{Escape}');

  // an agent below the session makes one: it joins the list
  await server.socket.push(
    artifactFrame(artifactRow(ids.live, 'Fresh mockup', { createdBySessionId: childId })),
  );
  await screen.findByRole('button', { name: 'All 3 artifacts made in this session' });
  // a session outside the tree makes one: it does not
  await server.socket.push(
    artifactFrame(
      artifactRow(ids.stranger, 'Not ours', { createdBySessionId: unrelatedSessionId }),
    ),
  );
  expect(screen.getByRole('button', { name: 'All 3 artifacts made in this session' })).toBeTruthy();

  await user.click(screen.getByRole('button', { name: 'All 3 artifacts made in this session' }));
  const reopened = await screen.findByRole('menu', { name: 'Artifacts of this session' });
  expect(within(reopened).getByRole('menuitem', { name: /Fresh mockup/ })).toBeTruthy();
  expect(within(reopened).queryByText('Not ours')).toBeNull();

  const opened = spyOn(window, 'open').mockImplementation(() => null);
  await user.click(within(reopened).getByRole('menuitem', { name: /Fresh mockup/ }));
  expect(opened).toHaveBeenCalledWith(`/artifacts/${ids.live}`, '_blank', 'noopener,noreferrer');
  expect(screen.getByRole('button', { name: 'All 3 artifacts made in this session' })).toBeTruthy();
  opened.mockRestore();
});
