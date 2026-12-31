import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'bun:test';

import { fakeSessionsServer, rootId, sessionEntry, SessionsHarness } from './testServer';

afterEach(cleanup);

test('Medium: the Pausing chip names the tool from the session view when no call was seen live (bug: #700 item 6: a page loaded while a session was pausing has no live event of the open tool call, so the Pausing chip said "waiting for its tool call"; the session view names the tool)', async () => {
  const server = fakeSessionsServer();
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  await screen.findByRole('textbox', { name: 'Message planner' });
  await server.socket.open();
  await server.socket.push({
    type: 'rowUpdated',
    kind: 'session',
    row: sessionEntry(rootId, { pause: 'pausing', openToolName: 'Bash' }),
  });
  expect(screen.getByText('Pausing · waiting for Bash')).toBeDefined();
});
