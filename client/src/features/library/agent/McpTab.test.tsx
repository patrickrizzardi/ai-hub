import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { fakeMcpHub, mcpServerView, McpHarness } from '../../mcpServers/testServer';
import { makeLibrary } from '../testServer';

afterEach(cleanup);

const entry = '/library?section=agents&id=1';

const openMcpTab = async (user: ReturnType<typeof userEvent.setup>): Promise<void> => {
  await user.click(await screen.findByRole('tab', { name: /^MCP/ }));
};

const savedMcpServerIds = (requests: ReturnType<typeof fakeMcpHub>['requests']): unknown =>
  (
    requests.filter((request) => request.method === 'PUT' && request.path === '/agents/1').at(-1)
      ?.body as { mcpServerIds?: unknown } | undefined
  )?.mcpServerIds;

// Bug: a tick on the MCP tab is not part of the save (the body leaves mcpServerIds out, so nothing
// attaches), is lost on reload, an untick does not detach, or a broken server looks like a healthy
// one. Tier: Medium (user flow).
test('a server is ticked, saved, still ticked after a reload, and unticked', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub([
    mcpServerView(1, { name: 'meshy' }),
    mcpServerView(2, {
      name: 'blender',
      testedAt: new Date().toISOString(),
      testResult: { ok: false, tools: [], error: 'The server refused the key (401)' },
    }),
  ]);
  render(<McpHarness transport={hub.transport} entry={entry} withLibrary />);
  await openMcpTab(user);

  const list = await screen.findByRole('table', { name: 'MCP servers' });
  // the broken server is visible in the list, with the hub's reason a hover away
  expect(within(list).getByText('test failed')).toBeDefined();
  await user.click(within(list).getByRole('checkbox', { name: 'Attach meshy' }));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull());
  expect(savedMcpServerIds(hub.requests)).toEqual([1]);

  // a reload: a fresh page reads the agent over GET
  cleanup();
  render(<McpHarness transport={hub.transport} entry={entry} withLibrary />);
  await openMcpTab(user);
  const reloaded = await screen.findByRole('table', { name: 'MCP servers' });
  expect(within(reloaded).getByRole('checkbox', { name: 'Detach meshy' })).toBeDefined();

  await user.click(within(reloaded).getByRole('checkbox', { name: 'Detach meshy' }));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull());
  expect(savedMcpServerIds(hub.requests)).toEqual([]);
});

// Bug: the hub does not push a delete nor the agents the server was attached to, so a server
// deleted in the MCP servers window stays on an open agent's tab (and in its saved list, so the
// next Save sends an id the hub no longer has). Tier: Medium (the cache swap the contract leaves to
// the client).
test('deleting a server removes it from an open agent’s tab without a reload', async () => {
  const user = userEvent.setup({ delay: null });
  const library = makeLibrary();
  const attached = library.agents.find((row) => row.id === 1);
  if (attached === undefined) {
    throw new Error('fixture agent 1 is missing');
  }
  attached.mcpServerIds = [1];
  const hub = fakeMcpHub([mcpServerView(1, { name: 'meshy' })], library);
  render(<McpHarness transport={hub.transport} entry={entry} withLibrary />);
  await openMcpTab(user);
  const list = await screen.findByRole('table', { name: 'MCP servers' });
  expect(within(list).getByRole('checkbox', { name: 'Detach meshy' })).toBeDefined();

  const card = within(screen.getByRole('region', { name: 'MCP servers' })).getByRole('article', {
    name: 'meshy',
  });
  await user.click(within(card).getByRole('button', { name: 'Edit meshy' }));
  await user.click(await screen.findByRole('button', { name: 'Delete' }));
  await user.click(screen.getByRole('button', { name: 'Delete meshy' }));

  await screen.findByRole('link', { name: 'Add one in Settings › MCP servers' });
  expect(screen.queryByRole('checkbox', { name: /meshy/ })).toBeNull();
  // the agent holds no deleted id, so nothing is waiting to be saved
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
});

// Bug: a database shows as an MCP server (no kind tag, no route, the wrong tool name in its
// details), or its failed Test is hidden on the list. Tier: Medium (user flow).
test('a database row shows its kind, its route, its tool name and a failed Test', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub([
    mcpServerView(1, {
      name: 'prod_orders',
      url: 'postgres://orders.internal:5432',
      hasKey: false,
      auth: 'none',
      testedAt: new Date().toISOString(),
      testResult: { ok: false, tools: [], error: 'connect ETIMEDOUT 10.0.3.41:5432' },
      database: {
        kind: 'postgres',
        host: 'orders.internal',
        port: 5432,
        name: 'orders',
        username: 'hub_readonly',
        tls: true,
        caPem: null,
        bastionServerId: 4,
        hasPassword: true,
      },
    }),
  ]);
  hub.sshServers = [
    { id: 4, name: 'prod-bastion', host: 'bastion.prod.example.net', sshUser: 'ec2-user' },
  ];
  render(<McpHarness transport={hub.transport} entry={entry} withLibrary />);
  await openMcpTab(user);

  const list = await screen.findByRole('table', { name: 'MCP servers' });
  expect(within(list).getByText('Postgres')).toBeDefined();
  expect(within(list).getByText('test failed')).toBeDefined();
  expect(await within(list).findByText(/via prod-bastion/)).toBeDefined();

  await user.click(within(list).getByText('prod_orders'));
  expect(within(list).getByText('mcp__prod_orders__query')).toBeDefined();
  expect(within(list).getByText(/One SQL statement per call/)).toBeDefined();
});
