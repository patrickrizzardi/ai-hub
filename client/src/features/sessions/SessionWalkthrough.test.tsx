import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { WalkthroughView } from '@shared/validation/Walkthrough';

import { fakeSessionsServer, rootId, sessionEntry, SessionsHarness, stored } from './testServer';
import { liveWalkthrough, walkthroughId } from './walkthroughFixture';

afterEach(cleanup);

const cardName = 'Walkthrough: Set up the tunnel';

test('Medium: a pushed walkthrough never shows, Done is not a press on the current step, or Stuck loses the owner words: the card shows the step, Done moves it on, Stuck sends its note', async () => {
  const user = userEvent.setup();
  const held: Array<WalkthroughView> = [];
  const server = fakeSessionsServer(
    { [rootId]: [stored(0, 'user', 'Walk me through the tunnel setup.')] },
    { pageLimit: 10, walkthroughs: { [rootId]: held } },
  );
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  await server.socket.open();
  await screen.findByText('Walk me through the tunnel setup.');

  held.push(liveWalkthrough());
  await server.socket.pushAll([
    { type: 'rowUpdated', kind: 'walkthrough', row: liveWalkthrough() },
    { type: 'rowUpdated', kind: 'session', row: sessionEntry(rootId, { state: 'waiting' }) },
  ]);
  const card = await screen.findByRole('group', { name: cardName });
  expect(within(card).getByRole('heading', { name: /Install the client/ })).toBeDefined();

  await user.click(within(card).getByRole('button', { name: /^Done/ }));
  await within(await screen.findByRole('group', { name: cardName })).findByRole('heading', {
    name: /Sign in/,
  });
  expect(server.requests.filter((request) => request.method === 'POST')).toEqual([
    {
      method: 'POST',
      path: `/walkthroughs/${walkthroughId}/press`,
      body: { stepKey: '1', kind: 'done' },
    },
  ]);

  await user.click(screen.getByRole('button', { name: /Stuck/ }));
  expect(await screen.findByRole('group', { name: 'Stuck note' })).toBeDefined();
  await user.type(
    screen.getByRole('textbox', { name: 'Message planner' }),
    'The sign-in page never loads',
  );
  await user.click(screen.getByRole('button', { name: 'Send' }));
  expect(server.socket.sent).toContainEqual(
    expect.objectContaining({
      type: 'send',
      sessionId: rootId,
      text: 'The sign-in page never loads',
      walkthroughStuck: { walkthroughId, stepKey: '2' },
    }),
  );
  expect(screen.queryByRole('group', { name: 'Stuck note' })).toBeNull();
});
