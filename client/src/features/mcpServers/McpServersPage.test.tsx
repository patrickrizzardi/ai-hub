import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { fakeMcpHub, mcpServerView, McpHarness, reachable } from './testServer';

afterEach(cleanup);

const lastBody = (
  requests: ReturnType<typeof fakeMcpHub>['requests'],
  method: string,
  path: string,
): unknown =>
  requests.filter((request) => request.method === method && request.path === path).at(-1)?.body;

// Sets a field to `text` in one paste: typing a key or an address character by character is slow,
// and these tests are about what a save sends.
const fill = async (
  user: ReturnType<typeof userEvent.setup>,
  field: HTMLElement,
  text: string,
): Promise<void> => {
  await user.click(field);
  await user.clear(field);
  await user.paste(text);
};

/** The card of a server, by its heading. */
const cardOf = (name: string): HTMLElement =>
  within(screen.getByRole('region', { name: 'MCP servers' })).getByRole('article', { name });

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
  await user.click(screen.getByRole('button', { name: 'Add a server' }));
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

  await user.click(await screen.findByRole('button', { name: 'Add server' }));
  await fill(user, screen.getByRole('textbox', { name: 'Name' }), 'Bad Name');
  await fill(user, screen.getByRole('textbox', { name: 'Address' }), 'http://mcp.example.com');
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add server' }));
  const refusal = await within(screen.getByRole('dialog')).findByRole('alert');
  expect(refusal.textContent).toContain('Must start with a lowercase letter');
  expect(screen.getByRole('textbox', { name: 'Name' }).getAttribute('aria-invalid')).toBe('true');
  await user.click(screen.getByRole('button', { name: 'Cancel' }));

  await user.click(within(cardOf('meshy')).getByRole('button', { name: 'Test' }));
  await within(cardOf('meshy')).findByText(/Failed: The server refused the key \(401\)/);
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
  expect(screen.queryByRole('button', { name: 'Add a server' })).toBeNull();
  down = false;
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(cardOf('meshy')).toBeDefined());
});

const oauthSettings = {
  clientId: '1234.5678',
  clientSecret: 'cs_secret_value',
  refreshToken: 'refresh-token-value',
};

const openDialog = async (
  user: ReturnType<typeof userEvent.setup>,
  name: string,
): Promise<HTMLElement> => {
  await user.click(
    within(await waitFor(() => cardOf(name))).getByRole('button', { name: `Edit ${name}` }),
  );
  return screen.findByRole('dialog', { name: `Edit ${name}` });
};

const saveAndClose = async (
  user: ReturnType<typeof userEvent.setup>,
  dialog: HTMLElement,
): Promise<void> => {
  await user.click(within(dialog).getByRole('button', { name: 'Save server' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
};

// Bug: Slack's token expires and the owner has nowhere to enter OAuth refresh settings; the three
// values go in the wrong fields, are sent half filled, or stay on the page after saving. Tier:
// Medium (a form that sends a secret).
test('a server is added with OAuth, and its secrets never come back', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub();
  render(<McpHarness transport={hub.transport} />);

  await user.click(await screen.findByRole('button', { name: 'Add a server' }));
  await fill(user, screen.getByRole('textbox', { name: 'Name' }), 'slack');
  await fill(user, screen.getByRole('textbox', { name: 'Address' }), 'https://mcp.slack.com/mcp');
  await user.click(screen.getByRole('radio', { name: 'OAuth refresh token' }));
  const save = screen.getByRole('button', { name: 'Add server' });

  // the empty-field validation: one field short and Save stays off, with nothing sent
  await fill(user, screen.getByRole('textbox', { name: 'Client ID' }), oauthSettings.clientId);
  await fill(user, screen.getByLabelText('Client secret'), oauthSettings.clientSecret);
  expect(save.hasAttribute('disabled')).toBe(true);
  await user.click(save);
  expect(hub.requests.some((request) => request.method === 'POST')).toBe(false);

  await fill(user, screen.getByLabelText('Refresh token'), oauthSettings.refreshToken);
  expect(save.hasAttribute('disabled')).toBe(false);
  await user.click(save);

  const card = await waitFor(() => cardOf('slack'));
  expect(lastBody(hub.requests, 'POST', '/mcp-servers')).toEqual({
    name: 'slack',
    url: 'https://mcp.slack.com/mcp',
    oauth: oauthSettings,
  });
  expect(within(card).getByText('OAuth set')).toBeDefined();
  expect(document.body.textContent).not.toContain(oauthSettings.clientSecret);
  expect(document.body.textContent).not.toContain(oauthSettings.refreshToken);
});

// Bug: opening an OAuth server shows the secrets or loses the client ID; saving without touching
// them sends them anyway (wiping or resending the secrets); changing one field sends only that one,
// which the hub refuses; changing the client ID alone is allowed with the secrets half empty. Tier:
// Medium (the edit flow of a secret).
test('an OAuth server’s secrets are sent only when changed, and then all three', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub([
    mcpServerView(1, {
      name: 'slack',
      hasKey: false,
      auth: 'oauth',
      oauthClientId: oauthSettings.clientId,
    }),
  ]);
  render(<McpHarness transport={hub.transport} />);

  // untouched secrets: only the renamed address is sent, and no oauth field
  let dialog = await openDialog(user, 'slack');
  expect(within(dialog).getByDisplayValue(oauthSettings.clientId)).toBe(
    within(dialog).getByRole('textbox', { name: 'Client ID' }),
  );
  expect(
    within(dialog).getByRole('group', { name: 'Client secret and refresh token' }),
  ).toBeDefined();
  expect(within(dialog).queryByLabelText('Client secret')).toBeNull();
  await fill(
    user,
    within(dialog).getByRole('textbox', { name: 'Address' }),
    'https://mcp.slack.com/v2',
  );
  await saveAndClose(user, dialog);
  expect(lastBody(hub.requests, 'PATCH', '/mcp-servers/1')).toEqual({
    url: 'https://mcp.slack.com/v2',
  });

  // a new client ID alone is not enough: the two secret fields open and Save stays off
  dialog = await openDialog(user, 'slack');
  await fill(user, within(dialog).getByRole('textbox', { name: 'Client ID' }), 'new.client');
  expect(within(dialog).getByRole('button', { name: 'Save server' }).hasAttribute('disabled')).toBe(
    true,
  );
  await fill(user, within(dialog).getByLabelText('Client secret'), 'cs_new');
  await fill(user, within(dialog).getByLabelText('Refresh token'), 'rt_new');
  await saveAndClose(user, dialog);
  expect(lastBody(hub.requests, 'PATCH', '/mcp-servers/1')).toEqual({
    oauth: { clientId: 'new.client', clientSecret: 'cs_new', refreshToken: 'rt_new' },
  });
  expect(document.body.textContent).not.toContain('cs_new');

  // Replace secrets: a new token with the same client ID sends all three
  dialog = await openDialog(user, 'slack');
  await user.click(within(dialog).getByRole('button', { name: 'Replace secrets' }));
  await fill(user, within(dialog).getByLabelText('Client secret'), 'cs_newer');
  expect(within(dialog).getByRole('button', { name: 'Save server' }).hasAttribute('disabled')).toBe(
    true,
  );
  await fill(user, within(dialog).getByLabelText('Refresh token'), 'rt_newer');
  await saveAndClose(user, dialog);
  expect(lastBody(hub.requests, 'PATCH', '/mcp-servers/1')).toEqual({
    oauth: { clientId: 'new.client', clientSecret: 'cs_newer', refreshToken: 'rt_newer' },
  });
});

// Bug: switching the sign-in leaves the old one stored (the hub refuses both together), or sends
// the new one without clearing the old; "No key" on an OAuth server does nothing. Tier: Medium (a
// switch between two secrets).
test('switching between an API key and OAuth sends the new one and clears the old', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub([mcpServerView(1, { name: 'slack' })]);
  render(<McpHarness transport={hub.transport} />);

  let dialog = await openDialog(user, 'slack');
  await user.click(within(dialog).getByRole('radio', { name: 'OAuth refresh token' }));
  await fill(
    user,
    within(dialog).getByRole('textbox', { name: 'Client ID' }),
    oauthSettings.clientId,
  );
  await fill(user, within(dialog).getByLabelText('Client secret'), oauthSettings.clientSecret);
  await fill(user, within(dialog).getByLabelText('Refresh token'), oauthSettings.refreshToken);
  await saveAndClose(user, dialog);
  expect(lastBody(hub.requests, 'PATCH', '/mcp-servers/1')).toEqual({
    oauth: oauthSettings,
    apiKey: null,
  });
  expect(within(cardOf('slack')).getByText('OAuth set')).toBeDefined();

  dialog = await openDialog(user, 'slack');
  await user.click(within(dialog).getByRole('radio', { name: 'API key' }));
  await fill(user, within(dialog).getByLabelText(/^API key/), 'msy_back_to_key');
  await saveAndClose(user, dialog);
  expect(lastBody(hub.requests, 'PATCH', '/mcp-servers/1')).toEqual({
    apiKey: 'msy_back_to_key',
    oauth: null,
  });
  expect(within(cardOf('slack')).getByText('key set')).toBeDefined();

  // "No key" clears whichever sign-in is stored
  dialog = await openDialog(user, 'slack');
  await user.click(within(dialog).getByRole('radio', { name: 'No key' }));
  await saveAndClose(user, dialog);
  expect(lastBody(hub.requests, 'PATCH', '/mcp-servers/1')).toEqual({ apiKey: null });
  expect(within(cardOf('slack')).getByText('no key')).toBeDefined();
});
