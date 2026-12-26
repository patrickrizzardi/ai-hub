import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { cardOf, fill, lastBody, openAddServer } from './mcpTestUi';
import { fakeMcpHub, mcpServerView, McpHarness } from './testServer';

afterEach(cleanup);

const prodBastion = {
  id: 4,
  name: 'prod-bastion',
  host: 'bastion.prod.example.net',
  sshUser: 'ec2-user',
};

const queryTool = { name: 'query', description: 'Runs one SQL statement' };

const savedPostgres = (
  over: Partial<Parameters<typeof mcpServerView>[1]> = {},
): ReturnType<typeof mcpServerView> =>
  mcpServerView(1, {
    name: 'prod_orders',
    url: 'postgres://orders.internal:5432',
    hasKey: false,
    auth: 'none',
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
    ...over,
  });

test('a Postgres is added through a bastion, shows its route, and a failed Test says why', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub();
  hub.sshServers = [prodBastion];
  render(<McpHarness transport={hub.transport} />);

  await user.click(await screen.findByRole('button', { name: 'Add a server or database' }));
  const dialog = await screen.findByRole('dialog', { name: 'Add Postgres database' });
  await fill(user, within(dialog).getByRole('textbox', { name: 'Name' }), 'prod_orders');
  await user.click(within(dialog).getByRole('radio', { name: 'Through an SSH bastion' }));
  await user.click(within(dialog).getByRole('combobox', { name: 'SSH bastion' }));
  await user.click(await screen.findByRole('option', { name: /prod-bastion/ }));
  await fill(
    user,
    within(dialog).getByRole('textbox', { name: 'Host' }),
    'orders.c9x2kq.rds.example.com',
  );
  await fill(user, within(dialog).getByRole('textbox', { name: /^Database/ }), 'orders');
  await fill(user, within(dialog).getByRole('textbox', { name: 'Username' }), 'hub_readonly');
  await fill(user, within(dialog).getByLabelText(/^Password/), 'p4ss-word');
  await user.click(within(dialog).getByRole('switch', { name: /Use TLS/ }));
  await user.click(within(dialog).getByRole('button', { name: 'Add database' }));

  const card = await waitFor(() => cardOf('prod_orders'));
  expect(lastBody(hub.requests, 'POST', '/mcp-servers')).toEqual({
    name: 'prod_orders',
    database: {
      kind: 'postgres',
      host: 'orders.c9x2kq.rds.example.com',
      port: 5432,
      name: 'orders',
      username: 'hub_readonly',
      password: 'p4ss-word',
      tls: true,
      caPem: null,
      bastionServerId: 4,
    },
  });
  expect(within(card).getByText('Postgres')).toBeDefined();
  expect(within(card).getByText('orders.c9x2kq.rds.example.com:5432/orders')).toBeDefined();
  expect(within(card).getByText(/Through/).textContent).toBe('Through prod-bastion · TLS');
  expect(document.body.textContent).not.toContain('p4ss-word');

  hub.testAnswers.set(1, {
    ok: false,
    tools: [],
    error: 'connect ETIMEDOUT 10.0.3.41:5432 through prod-bastion after 10 s',
  });
  await user.click(within(card).getByRole('button', { name: 'Test' }));
  await within(card).findByText('connect ETIMEDOUT 10.0.3.41:5432 through prod-bastion after 10 s');
  expect(within(card).getByRole('button', { name: 'Test again' })).toBeDefined();

  hub.testAnswers.set(1, { ok: true, tools: [queryTool] });
  await user.click(within(card).getByRole('button', { name: 'Test again' }));
  await within(card).findByText(/Reachable · a test read ran/);
  const tools = within(card).getByRole('list', { name: 'Tools it offers' });
  expect(
    within(tools)
      .getAllByRole('listitem')
      .map((item) => item.textContent),
  ).toEqual(['query']);
});

test('a bastion is added inline, trusted, and picked without leaving the dialog', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub();
  render(<McpHarness transport={hub.transport} />);

  await user.click(await screen.findByRole('button', { name: 'Add a server or database' }));
  const dialog = await screen.findByRole('dialog', { name: 'Add Postgres database' });
  await user.click(within(dialog).getByRole('radio', { name: 'Through an SSH bastion' }));
  await within(dialog).findByText(/You have no SSH servers yet/);
  await user.click(within(dialog).getByRole('combobox', { name: 'SSH bastion' }));
  await user.click(await screen.findByRole('option', { name: '+ Add an SSH server…' }));

  const stacked = await screen.findByRole('dialog', { name: 'Add SSH server' });
  await fill(user, within(stacked).getByRole('textbox', { name: 'Name' }), 'prod-bastion');
  await fill(
    user,
    within(stacked).getByRole('textbox', { name: 'Host' }),
    'bastion.prod.example.net',
  );
  await fill(user, within(stacked).getByRole('textbox', { name: 'SSH user' }), 'ec2-user');
  await user.click(within(stacked).getByRole('button', { name: 'Add server' }));
  await within(stacked).findByLabelText(/^Private key/);
  expect(
    within(stacked)
      .getAllByRole('alert')
      .map((alert) => alert.textContent)
      .join(' '),
  ).toContain('needs its private key');
  await fill(
    user,
    within(stacked).getByLabelText(/^Private key/),
    '-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----',
  );
  await user.click(within(stacked).getByRole('button', { name: 'Add server' }));
  const hostKeyStep = await screen.findByRole('dialog', { name: 'Confirm the host key' });
  expect(within(hostKeyStep).getByText('Host key of bastion.prod.example.net')).toBeDefined();
  expect(hub.sshServers.map((server) => server.name)).toEqual(['prod-bastion']);

  await user.click(within(hostKeyStep).getByRole('button', { name: 'Back' }));
  const again = await screen.findByRole('dialog', { name: 'Add SSH server' });
  expect(hub.sshServers).toEqual([]);
  expect(within(again).getByLabelText(/^Private key/)).toHaveProperty(
    'value',
    '-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----',
  );
  await user.click(within(again).getByRole('button', { name: 'Add server' }));
  await user.click(await screen.findByRole('button', { name: 'Trust and use as bastion' }));

  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add SSH server' })).toBeNull());
  expect(within(dialog).getByRole('combobox', { name: 'SSH bastion' }).textContent).toContain(
    'prod-bastion',
  );
});

test('a bastion whose host key can’t be read is not left saved, and its form keeps what was typed', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub();
  hub.hostKeyUnreadable = 'connect ECONNREFUSED 52.18.4.77:22';
  render(<McpHarness transport={hub.transport} />);

  await user.click(await screen.findByRole('button', { name: 'Add a server or database' }));
  const dialog = await screen.findByRole('dialog', { name: 'Add Postgres database' });
  await user.click(within(dialog).getByRole('radio', { name: 'Through an SSH bastion' }));
  await within(dialog).findByText(/You have no SSH servers yet/);
  await user.click(within(dialog).getByRole('combobox', { name: 'SSH bastion' }));
  await user.click(await screen.findByRole('option', { name: '+ Add an SSH server…' }));
  const stacked = await screen.findByRole('dialog', { name: 'Add SSH server' });
  await fill(user, within(stacked).getByRole('textbox', { name: 'Name' }), 'prod-bastion');
  await fill(user, within(stacked).getByRole('textbox', { name: 'Host' }), '52.18.4.77');
  await fill(user, within(stacked).getByRole('textbox', { name: 'SSH user' }), 'ec2-user');
  await fill(
    user,
    within(stacked).getByLabelText(/^Private key/),
    '-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----',
  );
  await user.click(within(stacked).getByRole('button', { name: 'Add server' }));

  expect((await within(stacked).findByRole('alert')).textContent).toBe(
    'The hub could not read the host key: connect ECONNREFUSED 52.18.4.77:22. Check the host and port, and that the bastion’s security group lets the hub in.',
  );
  expect(hub.sshServers).toEqual([]);
  expect(within(stacked).getByRole('textbox', { name: 'Name' })).toHaveProperty(
    'value',
    'prod-bastion',
  );
});

test('field problems are named under their fields, and Redis needs no username', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub();
  render(<McpHarness transport={hub.transport} />);

  await user.click(await screen.findByRole('button', { name: 'Add a server or database' }));
  const dialog = await screen.findByRole('dialog', { name: 'Add Postgres database' });
  await user.click(within(dialog).getByRole('button', { name: 'Add database' }));
  expect(within(dialog).getByText('Give it a name.')).toBeDefined();
  expect(within(dialog).getByText('The database’s host name or IP.')).toBeDefined();
  expect(within(dialog).getByText('The user the hub signs in as.')).toBeDefined();
  expect(document.activeElement).toBe(within(dialog).getByRole('textbox', { name: 'Name' }));
  expect(hub.requests.filter((request) => request.method === 'POST')).toEqual([]);

  await user.click(within(dialog).getByRole('radio', { name: 'Redis' }));
  expect(within(dialog).getByRole('textbox', { name: 'Port' })).toHaveProperty('value', '6379');
  await fill(user, within(dialog).getByRole('textbox', { name: 'Name' }), 'cache_sessions');
  await fill(user, within(dialog).getByRole('textbox', { name: 'Host' }), '10.0.8.12');
  await fill(user, within(dialog).getByRole('textbox', { name: /^DB number/ }), '16');
  await user.click(within(dialog).getByRole('button', { name: 'Add database' }));
  expect(within(dialog).getByText('A DB number from 0 to 15, or empty.')).toBeDefined();
  await fill(user, within(dialog).getByRole('textbox', { name: /^DB number/ }), '2');
  await user.click(within(dialog).getByRole('button', { name: 'Add database' }));

  await waitFor(() => cardOf('cache_sessions'));
  expect(lastBody(hub.requests, 'POST', '/mcp-servers')).toEqual({
    name: 'cache_sessions',
    database: {
      kind: 'redis',
      host: '10.0.8.12',
      port: 6379,
      name: '2',
      username: null,
      tls: false,
      caPem: null,
      bastionServerId: null,
    },
  });
  expect(within(cardOf('cache_sessions')).getByText('10.0.8.12:6379 · db 2')).toBeDefined();
});

test('an edit keeps the sealed password, replaces or removes it, and the hub’s refusal lands under the bastion', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub([savedPostgres()]);
  hub.sshServers = [prodBastion];
  render(<McpHarness transport={hub.transport} />);

  await user.click(
    within(await waitFor(() => cardOf('prod_orders'))).getByRole('button', {
      name: 'Edit prod_orders',
    }),
  );
  const dialog = await screen.findByRole('dialog', { name: 'Edit prod_orders' });
  expect(within(dialog).getByText(/Password set · sealed/)).toBeDefined();
  expect(within(dialog).queryByRole('radio', { name: 'Redis' })).toBeNull();
  expect(within(dialog).getByText(/Set when it was added/)).toBeDefined();
  expect(
    within(dialog).getByRole('button', { name: 'Save' }).getAttribute('disabled'),
  ).not.toBeNull();

  await fill(user, within(dialog).getByRole('textbox', { name: 'Host' }), 'orders-2.internal');
  hub.databaseRefusal = {
    status: 409,
    message:
      'The host key of server "prod-bastion" is not confirmed yet. Confirm it on the server\'s page',
  };
  await user.click(within(dialog).getByRole('button', { name: 'Save' }));
  const refusal = await within(dialog).findAllByText(
    /host key of server "prod-bastion" is not confirmed/,
  );
  expect(refusal).toHaveLength(2);
  expect(
    within(dialog).getByRole('combobox', { name: 'SSH bastion' }).getAttribute('aria-invalid'),
  ).toBe('true');

  hub.databaseRefusal = null;
  await user.click(within(dialog).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(lastBody(hub.requests, 'PATCH', '/mcp-servers/1')).toEqual({
    database: {
      kind: 'postgres',
      host: 'orders-2.internal',
      port: 5432,
      name: 'orders',
      username: 'hub_readonly',
      tls: true,
      caPem: null,
      bastionServerId: 4,
    },
  });

  await user.click(screen.getByRole('button', { name: 'Edit prod_orders' }));
  await user.click(await screen.findByRole('button', { name: 'Replace password' }));
  await fill(user, screen.getByLabelText(/^New password/), 'second-pass');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(lastBody(hub.requests, 'PATCH', '/mcp-servers/1')).toMatchObject({
    database: { host: 'orders-2.internal', password: 'second-pass' },
  });
  expect(document.body.textContent).not.toContain('second-pass');

  await user.click(screen.getByRole('button', { name: 'Edit prod_orders' }));
  await user.click(await screen.findByRole('button', { name: 'Remove password' }));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(lastBody(hub.requests, 'PATCH', '/mcp-servers/1')).toMatchObject({
    database: { password: null },
  });
});

test('deleting a database asks once more and names the agents that lose it', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub([savedPostgres()]);
  hub.sshServers = [prodBastion];
  for (const row of hub.library.agents) {
    row.mcpServerIds = [1];
  }
  render(<McpHarness transport={hub.transport} />);

  await user.click(
    within(await waitFor(() => cardOf('prod_orders'))).getByRole('button', {
      name: 'Edit prod_orders',
    }),
  );
  await screen.findByRole('dialog', { name: 'Edit prod_orders' });
  await user.click(screen.getByRole('button', { name: 'Delete' }));
  expect((await screen.findByRole('alert')).textContent).toContain(
    'Delete prod_orders? 3 agents lose its tool at once. Its sealed password goes too.',
  );
  await user.click(screen.getByRole('button', { name: 'Keep it' }));
  expect(hub.servers).toHaveLength(1);
  await user.click(screen.getByRole('button', { name: 'Delete' }));
  await user.click(screen.getByRole('button', { name: 'Delete for good' }));
  await screen.findByRole('heading', { name: 'No MCP servers yet' });
  expect(hub.servers).toEqual([]);
});

test('Kind switches between an MCP server and a database without losing the name', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub([mcpServerView(1, { name: 'meshy' })]);
  render(<McpHarness transport={hub.transport} />);

  await openAddServer(user, 'Add server or database');
  const dialog = await screen.findByRole('dialog', { name: 'Add MCP server' });
  await fill(user, within(dialog).getByRole('textbox', { name: 'Name' }), 'warehouse');
  await user.click(within(dialog).getByRole('radio', { name: 'MySQL' }));
  const database = await screen.findByRole('dialog', { name: 'Add MySQL database' });
  expect(within(database).getByRole('textbox', { name: 'Name' })).toHaveProperty(
    'value',
    'warehouse',
  );
  expect(within(database).getByRole('textbox', { name: 'Port' })).toHaveProperty('value', '3306');
  expect(document.activeElement).toBe(within(database).getByRole('radio', { name: 'MySQL' }));
});
