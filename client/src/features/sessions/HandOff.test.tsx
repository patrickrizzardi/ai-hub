import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { Transport } from '../library/api/http';
import type { SessionTreeEntry } from './api/types';
import { fakeSessionsServer, rootId, sessionEntry, SessionsHarness, startedId } from './testServer';

afterEach(cleanup);

/**
 * The fake hub with the hand-off route added to it: it answers the root's own row, as the real
 * route does (no successor yet). `finish` is the hub finishing the
 * hand-off: the successor exists from then on and the rows to push are returned.
 */
const hubWithHandOff = (): {
  readonly server: ReturnType<typeof fakeSessionsServer>;
  readonly transport: Transport;
  readonly handOffRequests: Array<string>;
  readonly finish: () => { earlier: SessionTreeEntry; successor: SessionTreeEntry };
} => {
  const successors: Array<SessionTreeEntry> = [];
  const server = fakeSessionsServer({}, { others: successors });
  const handOffRequests: Array<string> = [];
  const root = sessionEntry(rootId);
  // the root's tree once the hand-off is finished, which a read of it afterwards must show
  let finished: SessionTreeEntry | null = null;
  const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  return {
    server,
    handOffRequests,
    transport: {
      ...server.transport,
      fetch: async (input, init) => {
        if (finished !== null && input.endsWith(`/sessions/${rootId}/tree`)) {
          return json([finished]);
        }
        if (init?.method !== 'POST' || !input.endsWith(`/sessions/${rootId}/hand-off`)) {
          return server.transport.fetch(input, init);
        }
        handOffRequests.push(input);
        return json(root);
      },
    },
    finish: () => {
      const successor = sessionEntry(startedId(1), { state: 'idle', ownCostMicros: 0 });
      successors.push(successor);
      const earlier = { ...root, retired: true, replacedBySessionId: successor.id };
      finished = earlier;
      return { earlier, successor };
    },
  };
};

// Bug: a hand-off whose waiting state or redirect is lost leaves Chief on a retired session with no sign the work moved: the chip never shows while the agent writes its note, Retire stays live under it, the successor's row never opens the chat, or the old session keeps a message box and no way forward. Tier: Medium (the hand-off user flow).
test('hand off a session: confirm, wait for the row, land on the successor with the link back', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = hubWithHandOff();
  const { server } = hub;
  render(<SessionsHarness transport={hub.transport} entry={`/sessions?id=${rootId}`} />);
  await server.socket.open();

  await user.click(await screen.findByRole('button', { name: 'Hand off' }));
  const confirm = await screen.findByRole('dialog', { name: /^Hand off .* to a fresh session\?$/ });
  await user.click(within(confirm).getByRole('button', { name: 'Hand off' }));

  // the hub accepted: the button gives way to the chip, and Retire and Hand to… wait for the hand-off
  const chip = await screen.findByRole('status', { name: '' });
  expect(chip.textContent).toContain('Handing off · writing its note');
  expect(screen.queryByRole('button', { name: 'Hand off' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Retire' }).getAttribute('aria-disabled')).toBe('true');
  expect(screen.getByRole('button', { name: 'Hand to…' }).getAttribute('aria-disabled')).toBe(
    'true',
  );
  expect(hub.handOffRequests).toHaveLength(1);

  // the hub finishes: the row arrives with its successor, and the chat opens it
  const { earlier, successor } = hub.finish();
  await server.socket.pushAll([
    { type: 'rowUpdated', kind: 'session', row: successor },
    { type: 'rowUpdated', kind: 'session', row: earlier },
  ]);
  const earlierLink = await screen.findByRole('link', { name: 'Open the earlier session' });
  expect(earlierLink.getAttribute('href')).toBe(`/sessions?id=${earlier.id}`);
  expect(screen.getByText('Handed off.')).toBeDefined();
  expect(screen.queryByRole('link', { name: 'Continued in →' })).toBeNull();
  expect(screen.queryByText(/Handing off/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Retire' }).getAttribute('aria-disabled')).toBeNull();
});
