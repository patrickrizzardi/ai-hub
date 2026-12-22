import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { SessionsServer } from '@/features/sessions/testServer';
import {
  childEntry,
  childId,
  fakeSessionsServer,
  HubHarness,
  rootId,
  sessionEntry,
} from '@/features/sessions/testServer';

import type { PauseAllState } from '@shared/validation/PauseAll';

import { OrgPage } from '../OrgPage';

afterEach(cleanup);

const newId = '33333333-3333-4333-8333-333333333333';
const observerId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const chiefId = '55555555-5555-4555-8555-555555555555';
const noProjectId = '66666666-6666-4666-8666-666666666666';
const crossId = '77777777-7777-4777-8777-777777777777';
const loneChiefId = '88888888-8888-4888-8888-888888888888';
const loneKidId = '99999999-9999-4999-8999-999999999999';

/**
 * The Running view on a fresh fake hub, loaded: the lead and the agent it dispatched are drawn.
 * Each test below owns one contract and opens its own, so none carries the others' pushes and
 * each stays well inside the suite's 1 second limit when the machine is busy.
 */
const openRunning = async (): Promise<{
  readonly server: SessionsServer;
  readonly lead: HTMLElement;
}> => {
  const server = fakeSessionsServer();
  render(
    <HubHarness transport={server.transport} entry="/org?view=running">
      <OrgPage />
    </HubHarness>,
  );
  const lead = await screen.findByRole('button', { name: /^planner.*project lead/ });
  return { server, lead };
};

// Bug: a session the hub pushes after load never gets a node and a line on the chart, so the
// chart stops showing who dispatched whom until a reload. Tier: Medium (the Running view's live
// feed, HTTP and socket).
test('a pushed session adds its node and line, with no refetch of the list', async () => {
  const { server, lead } = await openRunning();

  // the lead and the agent it dispatched, drawn from GET /sessions: one tree, one line, no chevron
  expect(lead.textContent).toContain('Lead');
  expect(screen.getByRole('button', { name: /^recon, Running$/ })).toBeDefined();
  expect(screen.getAllByRole('img', { name: 'planner to recon' })).toHaveLength(1);
  expect(screen.queryByRole('img', { name: /^message, / })).toBeNull();

  // a dispatch the hub pushes: its node and its line appear
  await server.socket.open();
  await server.socket.push({
    type: 'rowUpdated',
    kind: 'session',
    row: childEntry({ id: newId, title: 'Check the lockfile', parentSessionId: rootId }),
  });
  expect(screen.getAllByRole('button', { name: /^recon, Running$/ })).toHaveLength(2);
  expect(screen.getAllByRole('img', { name: 'planner to recon' })).toHaveLength(2);
});

// Bug: a flow message animates the wrong line or the wrong way, so the chart shows the task
// going up or the debrief going down. Tier: Medium (the Running view's live feed, socket).
test('a flow message travels the right line: the task down in the delegate colour, the debrief up in green', async () => {
  const { server } = await openRunning();

  await server.socket.open();
  await server.socket.push({
    type: 'flow',
    fromSessionId: rootId,
    toSessionId: childId,
    line: 'delegate',
    what: 'message',
  });
  expect(screen.getByRole('img', { name: 'message, planner to recon' })).toBeDefined();
  await server.socket.push({
    type: 'flow',
    fromSessionId: childId,
    toSessionId: rootId,
    line: 'delegate',
    what: 'debrief',
  });
  expect(screen.getByRole('img', { name: 'debrief, recon to planner' })).toBeDefined();
});

// Bug: a click on a node picks the wrong session, or offers no way to its conversation, so the
// chart cannot lead to what an agent said. Tier: Medium (the Running view's side panel).
test('a click picks the session and offers its conversation on the Sessions page, an observer one as observing', async () => {
  const { server } = await openRunning();

  const node = screen.getByRole('button', { name: /^recon, Running$/ });
  await userEvent.click(node);
  expect(screen.getByRole('link', { name: /Open in Sessions/ }).getAttribute('href')).toBe(
    `/sessions?id=${childId}`,
  );

  await server.socket.open();
  await server.socket.pushAll([
    {
      type: 'rowUpdated',
      kind: 'session',
      row: sessionEntry(observerId, {
        agentId: 2,
        mode: 'observe',
        title: 'recon observing the lead',
        parentSessionId: rootId,
      }),
    },
  ]);
  const observerNode = await waitFor(() => {
    const unpicked = screen
      .getAllByRole('button', { name: /^recon, / })
      .find((recon) => recon.getAttribute('aria-pressed') === 'false');
    if (unpicked === undefined) {
      throw new Error('The observer session has no node yet');
    }
    return unpicked;
  });
  await userEvent.click(observerNode);
  expect(screen.getByText('Observing').closest('dd')?.textContent).toBe('Observing this tree');
  expect(screen.getByText('observer')).toBeDefined();
});

// Bug: a session with no project that started the lead is left off the top of its tree, or a run
// with no project anywhere is left off the chart altogether (seen live). Tier: Medium (the Running
// view's tree building from pushed rows).
test('sessions with no project are nodes of their tree, above the lead or on their own', async () => {
  const { server } = await openRunning();
  await server.socket.open();

  // a session with no project that the lead started is a node of its tree, tagged; a lead it
  // dispatched into another project heads that project's tree and is joined to it
  await server.socket.pushAll([
    {
      type: 'rowUpdated',
      kind: 'session',
      row: sessionEntry(noProjectId, {
        agentId: 2,
        projectId: null,
        noProject: true,
        title: 'Check the licence',
        parentSessionId: rootId,
      }),
    },
    {
      type: 'rowUpdated',
      kind: 'session',
      row: sessionEntry(crossId, { agentId: 3, projectId: 2, parentSessionId: noProjectId }),
    },
  ]);
  expect(screen.getByRole('button', { name: /^recon, Running, no project$/ })).toBeDefined();
  expect(screen.getAllByRole('button', { name: /^planner.*project lead/ })).toHaveLength(2);
  expect(screen.getByText('claude-v3')).toBeDefined();
  expect(screen.getAllByRole('img', { name: 'planner to recon' })).toHaveLength(2);
  expect(screen.getByRole('img', { name: 'recon to planner' })).toBeDefined();

  // a session with no project that dispatched the lead is drawn above it, with a line down to it
  await server.socket.pushAll([
    {
      type: 'rowUpdated',
      kind: 'session',
      row: sessionEntry(chiefId, {
        agentId: 1,
        projectId: null,
        noProject: true,
        title: 'Run the week',
      }),
    },
    {
      type: 'rowUpdated',
      kind: 'session',
      row: sessionEntry(rootId, { parentSessionId: chiefId }),
    },
  ]);
  expect(screen.getByRole('button', { name: /^executor, Running$/ })).toBeDefined();
  expect(screen.getByRole('img', { name: 'executor to planner' })).toBeDefined();

  // a run with no project anywhere: the session that started it stands on the chart, placed, with
  // the no-project agent it dispatched on a line from it
  await server.socket.pushAll([
    {
      type: 'rowUpdated',
      kind: 'session',
      row: sessionEntry(loneChiefId, {
        agentId: 1,
        projectId: null,
        noProject: true,
        title: 'Tune the definitions',
      }),
    },
    {
      type: 'rowUpdated',
      kind: 'session',
      row: sessionEntry(loneKidId, {
        agentId: 2,
        projectId: null,
        noProject: true,
        parentSessionId: loneChiefId,
      }),
    },
  ]);
  expect(screen.getAllByRole('button', { name: /^executor, Running$/ })).toHaveLength(2);
  expect(screen.getAllByRole('img', { name: 'executor to recon' })).toHaveLength(1);
});

const pauseAllWithRunning = (runningIds: ReadonlyArray<string>): PauseAllState => ({
  allPaused: false,
  kind: null,
  pausedAt: null,
  toStop: 0,
  running: runningIds.length,
  runningIds: [...runningIds],
  runningByProject: [],
  runningLeadIds: [],
  held: 0,
  sessions: [],
  pausedOwn: 0,
  ownPaused: [],
});

test('Medium: Running now read 2 while the bar read 1, counting every session in the window not the running ones', async () => {
  const server = fakeSessionsServer();
  const transport = {
    ...server.transport,
    fetch: async (input: string, init?: RequestInit): Promise<Response> =>
      new URL(input, 'http://localhost').pathname.endsWith('/pause-all')
        ? Response.json(pauseAllWithRunning([childId]))
        : server.transport.fetch(input, init),
  };
  render(
    <HubHarness transport={transport} entry="/org?view=running">
      <OrgPage />
    </HubHarness>,
  );
  await screen.findByRole('button', { name: /^planner.*project lead/ });

  const column = screen.getByRole('region', { name: 'Running now' });
  await waitFor(() => expect(column.textContent).toContain('1 session across 1 project'));
  expect(column.textContent).not.toContain('2 sessions');
});
