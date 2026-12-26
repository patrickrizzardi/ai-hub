import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { cardOf, fill, lastBody, openAddServer } from './mcpTestUi';
import { fakeMcpHub, mcpServerView, McpHarness, reachable } from './testServer';

afterEach(cleanup);

// Bug: the owner adds Meshy and its key is lost, sent in the wrong field, or stays visible (in the
// page, or in the box when the dialog opens again); a Test shows no tools or no failure; an edit
// resends fields it did not change, so a rename wipes the stored Test; Replace sends nothing or
// Remove leaves the key behind; a delete leaves the card in place. Tier: Medium (the page's main
// flow, and a secret that must never come back).
test('a server is added and tested, and its key never comes back', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub();
  render(<McpHarness transport={hub.transport} />);

  await screen.findByRole('heading', { name: 'No MCP servers yet' });
  await openAddServer(user, 'Add a server or database');
  await fill(user, screen.getByRole('textbox', { name: 'Name' }), 'meshy');
  await fill(user, screen.getByRole('textbox', { name: 'Address' }), 'https://mcp.meshy.ai/mcp');
  await fill(user, screen.getByLabelText(/^API key/), 'msy_secret_key');
  await user.click(screen.getByRole('button', { name: 'Add server' }));

  const card = await waitFor(() => cardOf('meshy'));
  expect(lastBody(hub.requests, 'POST', '/mcp-servers')).toEqual({
    name: 'meshy',
    url: 'https://mcp.meshy.ai/mcp',
    apiKey: 'msy_secret_key',
  });
  expect(within(card).getByText('key set')).toBeDefined();
  expect(within(card).getByText('Not tested yet')).toBeDefined();
  expect(document.body.textContent).not.toContain('msy_secret_key');

  await user.click(within(card).getByRole('button', { name: 'Test' }));
  const tools = await within(card).findByRole('list', { name: 'Tools it offers' });
  expect(
    within(tools)
      .getAllByRole('listitem')
      .map((item) => item.textContent),
  ).toEqual(['text_to_3d', 'retexture']);
  expect(within(card).getByText(/Reachable · 2 tools/)).toBeDefined();
});

// Bug: an edit resends fields it did not change; a new address leaves the old Test standing;
// Replace sends nothing, Remove leaves the key behind, or the replacement shows afterwards; a delete
// leaves the card in place. Tier: Medium (the page's edit flow, and a secret that must never come
// back).
test('a server’s address and key are changed and it is deleted', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub([
    mcpServerView(1, {
      name: 'meshy',
      url: 'https://mcp.meshy.ai/mcp',
      testResult: reachable,
      testedAt: new Date().toISOString(),
    }),
  ]);
  render(<McpHarness transport={hub.transport} />);
  const card = await waitFor(() => cardOf('meshy'));

  // an edit sends only the field that changed
  await user.click(within(card).getByRole('button', { name: 'Edit meshy' }));
  const dialog = await screen.findByRole('dialog', { name: 'Edit meshy' });
  expect(within(dialog).getByText(/Key set/)).toBeDefined();
  expect(within(dialog).getByRole('group', { name: 'API key' })).toBeDefined();
  const address = within(dialog).getByRole('textbox', { name: 'Address' });
  await fill(user, address, 'https://mcp.meshy.ai/v2/mcp');
  await user.click(within(dialog).getByRole('button', { name: 'Save server' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(lastBody(hub.requests, 'PATCH', '/mcp-servers/1')).toEqual({
    url: 'https://mcp.meshy.ai/v2/mcp',
  });
  // a new address clears the stored Test
  expect(within(cardOf('meshy')).getByText('Not tested yet')).toBeDefined();

  await user.click(screen.getByRole('button', { name: 'Edit meshy' }));
  await user.click(await screen.findByRole('button', { name: 'Replace key' }));
  await fill(user, screen.getByLabelText(/^New API key/), 'msy_second_key');
  await user.click(screen.getByRole('button', { name: 'Save server' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(lastBody(hub.requests, 'PATCH', '/mcp-servers/1')).toEqual({ apiKey: 'msy_second_key' });
  expect(document.body.textContent).not.toContain('msy_second_key');

  await user.click(screen.getByRole('button', { name: 'Edit meshy' }));
  await user.click(await screen.findByRole('button', { name: 'Remove key' }));
  await user.click(screen.getByRole('button', { name: 'Save server' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(lastBody(hub.requests, 'PATCH', '/mcp-servers/1')).toEqual({ apiKey: null });
  expect(within(cardOf('meshy')).getByText('no key')).toBeDefined();

  await user.click(screen.getByRole('button', { name: 'Edit meshy' }));
  await user.click(await screen.findByRole('button', { name: 'Delete' }));
  await user.click(screen.getByRole('button', { name: 'Delete meshy' }));
  await screen.findByRole('heading', { name: 'No MCP servers yet' });
  expect(hub.servers).toEqual([]);
});

// Bug: the server refuses a name or address and the owner sees nothing (or the hub's words land
// nowhere near the field); a failed Test hides its error, so a broken server looks fine. Tier:
// Medium (the two error states a caller handles differently).
test('a refused field shows the hub’s message under it, and a failed Test shows why', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub([mcpServerView(1, { name: 'meshy' })]);
  hub.testAnswers.set(1, { ok: false, tools: [], error: 'The server refused the key (401)' });
  render(<McpHarness transport={hub.transport} />);

  await openAddServer(user, 'Add server or database');
  await fill(user, screen.getByRole('textbox', { name: 'Name' }), 'Bad Name');
  await fill(user, screen.getByRole('textbox', { name: 'Address' }), 'http://mcp.example.com');
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add server' }));
  const refusal = await within(screen.getByRole('dialog')).findByRole('alert');
  expect(refusal.textContent).toContain('Must start with a lowercase letter');
  expect(screen.getByRole('textbox', { name: 'Name' }).getAttribute('aria-invalid')).toBe('true');
  await user.click(screen.getByRole('button', { name: 'Cancel' }));

  await user.click(within(cardOf('meshy')).getByRole('button', { name: 'Test' }));
  const failure = await within(cardOf('meshy')).findByText('The server refused the key (401)');
  expect(failure.parentElement?.textContent).toContain('Failed: ');
  expect(within(cardOf('meshy')).getByRole('button', { name: 'Test again' })).toBeDefined();
});

// Bug: a failed load shows an empty list (so the owner adds a duplicate) or no way back. Tier:
// Medium (the load error a caller handles differently).
test('a failed load says so and Try again reads the list', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub([mcpServerView(1, { name: 'meshy' })]);
  const reachableFetch = hub.transport.fetch;
  let down = true;
  hub.transport = {
    ...hub.transport,
    fetch: async (input, init): Promise<Response> =>
      down && input.endsWith('/mcp-servers')
        ? new Response(JSON.stringify({ error: 'The hub is down' }), {
            status: 503,
            headers: { 'content-type': 'application/json' },
          })
        : reachableFetch(input, init),
  };
  render(<McpHarness transport={hub.transport} />);

  await screen.findByText('The hub is down');
  expect(screen.queryByRole('button', { name: 'Add a server or database' })).toBeNull();
  down = false;
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(cardOf('meshy')).toBeDefined());
});

// Bug: the owner puts a service on an SSH server and the place is sent wrong (a url, a key field, a
// server id that is not the pick) or its card names no server; the hub's refusal of the SSH server
// (a 409) shows nowhere near the picker, or stays in the dialog after the owner switches to a hosted
// address, where it no longer applies. Tier: Medium (the SSH form's flow: the happy path and the one
// refusal a caller handles differently).
test('a server is put on an SSH server, and a refusal of that server shows at the picker', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub();
  hub.sshServers = [{ id: 7, name: 'edge-vm', host: '10.0.0.5', sshUser: 'owner' }];
  hub.sshRefusal = { status: 409, message: 'The server has no private key yet' };
  render(<McpHarness transport={hub.transport} />);

  await openAddServer(user, 'Add a server or database');
  const dialog = screen.getByRole('dialog');
  await fill(user, within(dialog).getByRole('textbox', { name: 'Name' }), 'unreal');
  await user.click(within(dialog).getByRole('radio', { name: 'Runs on an SSH server' }));
  await user.click(within(dialog).getByRole('combobox', { name: 'SSH server' }));
  await user.click(await screen.findByRole('option', { name: /edge-vm/ }));
  await fill(user, within(dialog).getByRole('textbox', { name: 'Port' }), '8123');
  await fill(user, within(dialog).getByRole('textbox', { name: 'Path' }), '/mcp');
  expect(within(dialog).queryByRole('textbox', { name: 'Address' })).toBeNull();
  await user.click(within(dialog).getByRole('button', { name: 'Add server' }));

  const refusal = await within(dialog).findByRole('alert');
  expect(refusal.textContent).toContain('The server has no private key yet');
  const picker = within(dialog).getByRole('combobox', { name: 'SSH server' });
  expect(picker.getAttribute('aria-invalid')).toBe('true');
  expect(picker.getAttribute('aria-describedby')).toBe(refusal.id);

  await user.click(within(dialog).getByRole('radio', { name: 'Hosted (URL)' }));
  expect(within(dialog).queryByRole('alert')).toBeNull();
  await user.click(within(dialog).getByRole('radio', { name: 'Runs on an SSH server' }));

  hub.sshRefusal = null;
  await user.click(within(dialog).getByRole('button', { name: 'Add server' }));
  const card = await waitFor(() => cardOf('unreal'));
  expect(lastBody(hub.requests, 'POST', '/mcp-servers')).toEqual({
    name: 'unreal',
    ssh: { serverId: 7, port: 8123, path: '/mcp' },
  });
  expect(within(card).getByText('SSH server edge-vm · port 8123 · /mcp')).toBeDefined();
});
