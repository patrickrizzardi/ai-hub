import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import {
  childEntry,
  fakeSessionsServer,
  HubHarness,
  rootId,
  sessionEntry,
} from '@/features/sessions/testServer';

import { OrgPage } from '../OrgPage';

afterEach(cleanup);

const newId = '33333333-3333-4333-8333-333333333333';
const chiefId = '55555555-5555-4555-8555-555555555555';

// Bug: a session the hub pushes after load never gets a node and a line on the chart, or a flow
// message animates the wrong line or the wrong way, so the chart stops showing who is talking to
// whom, or a session with no project that started the lead is left off the top of its tree. Tier:
// Medium (the Running view's live feed, one flow through the real tree, HTTP and socket).
test('a pushed session adds its node and line, and a flow message travels the right line', async () => {
  const server = fakeSessionsServer();
  const { container } = render(
    <HubHarness transport={server.transport} entry="/org?view=running">
      <OrgPage />
    </HubHarness>,
  );

  // the lead and the agent it dispatched, drawn from GET /sessions: one tree, one line, no chevron
  expect(
    (await screen.findByRole('button', { name: /^planner.*project lead/ })).textContent,
  ).toContain('Lead');
  expect(screen.getByRole('button', { name: /^recon, Running$/ })).toBeDefined();
  expect(container.querySelectorAll('[data-line]')).toHaveLength(1);
  expect(container.querySelector('[data-flow]')).toBeNull();

  // a dispatch the hub pushes: its node and its line appear with no refetch of the list
  await server.socket.open();
  await server.socket.push({
    type: 'rowUpdated',
    kind: 'session',
    row: childEntry({ id: newId, title: 'Check the lockfile', parentSessionId: rootId }),
  });
  expect(screen.getAllByRole('button', { name: /^recon, Running$/ })).toHaveLength(2);
  expect(container.querySelector(`[data-line="${newId}"]`)).not.toBeNull();

  // the task goes down its line, in the delegate colour; the debrief comes back up it, in green
  await server.socket.push({
    type: 'flow',
    fromSessionId: rootId,
    toSessionId: newId,
    line: 'delegate',
    what: 'message',
  });
  const down = container.querySelector(`[data-flow="${newId}"]`);
  expect(down?.getAttribute('data-flow-direction')).toBe('down');
  expect(down?.className).toContain('bg-line-delegate');
  await server.socket.push({
    type: 'flow',
    fromSessionId: newId,
    toSessionId: rootId,
    line: 'delegate',
    what: 'debrief',
  });
  const up = container.querySelector('[data-flow-what="debrief"]');
  expect(up?.getAttribute('data-flow')).toBe(newId);
  expect(up?.getAttribute('data-flow-direction')).toBe('up');
  expect(up?.className).toContain('bg-ok');

  // a click picks the session and offers its conversation on the Sessions page
  const pushed = screen
    .getAllByRole('button', { name: /^recon, Running$/ })
    .find((node) => node.getAttribute('data-session') === newId);
  if (pushed === undefined) {
    throw new Error('the pushed session has no node');
  }
  await userEvent.click(pushed);
  expect(screen.getByRole('link', { name: /Open in Sessions/ }).getAttribute('href')).toBe(
    `/sessions?id=${newId}`,
  );

  // a session with no project that dispatched the lead is drawn above it, with a line down to it
  await server.socket.push({
    type: 'rowUpdated',
    kind: 'session',
    row: sessionEntry(chiefId, {
      agentId: 1,
      projectId: null,
      noProject: true,
      title: 'Run the week',
    }),
  });
  await server.socket.push({
    type: 'rowUpdated',
    kind: 'session',
    row: sessionEntry(rootId, { parentSessionId: chiefId }),
  });
  expect(screen.getByRole('button', { name: /^executor, Running$/ })).toBeDefined();
  expect(container.querySelector(`[data-line="${rootId}"]`)).not.toBeNull();
});
