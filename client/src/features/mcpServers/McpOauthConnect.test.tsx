import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, jest, test } from 'bun:test';

import { cardOf, fill, lastBody, openAddServer, openDialog, stubWindowOpen } from './mcpTestUi';
import { fakeMcpHub, mcpServerView, McpHarness } from './testServer';

let windows = stubWindowOpen();
beforeEach(() => {
  windows = stubWindowOpen();
});
afterEach(() => {
  windows.restore();
  cleanup();
  jest.useRealTimers();
});

const advanceFakeClockLettingHubAnswer = async (ms: number): Promise<void> => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
    for (let turn = 0; turn < 6; turn += 1) {
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
      jest.advanceTimersByTime(0);
    }
  });
};

const connectedServer = (
  over: Parameters<typeof mcpServerView>[1] = {},
  id = 1,
): ReturnType<typeof mcpServerView> =>
  mcpServerView(id, {
    name: 'linear',
    url: 'https://mcp.linear.app/mcp',
    hasKey: false,
    auth: 'oauth',
    oauthClientId: 'hub-6f2c',
    oauthSettings: {
      scope: null,
      extraParams: {},
      authorizeUrl: null,
      tokenUrl: null,
      registrationUrl: null,
      tokenPath: null,
    },
    oauthConnectResult: { at: '2026-12-02T14:42:00.000Z', ok: true, reason: null, detail: null },
    ...over,
  });

const addLinear = async (user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> => {
  await openAddServer(user, 'Add a server or database');
  await fill(user, screen.getByRole('textbox', { name: 'Name' }), 'linear');
  await fill(user, screen.getByRole('textbox', { name: 'Address' }), 'https://mcp.linear.app/mcp');
  await user.click(screen.getByRole('radio', { name: 'OAuth sign-in' }));
  return screen.getByRole('dialog', { name: 'Add MCP server' });
};

// Bug: the owner adds a server with OAuth and "Add and connect" saves nothing, saves without the
// scopes and extra parameters, opens no sign-in tab, sends the tab to the wrong address, or never
// shows the result the callback pushed. Tier: Medium (the Connect flow end to end).
test('Add and connect saves the settings, opens the provider, and follows the pushed result', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub();
  render(<McpHarness transport={hub.transport} />);

  const dialog = await addLinear(user);
  await within(dialog).findByText(/Found the sign-in at/);
  expect(within(dialog).getByText('mcp.linear.app', { selector: 'b' })).toBeDefined();
  // the callback URL is the hub's, to register in the provider's app
  expect(
    await within(dialog).findByDisplayValue('https://hub.example.com/api/v1/mcp-oauth/callback'),
  ).toBeDefined();
  expect(within(dialog).getByText(/The server offers:/).textContent).toContain('read write');
  expect(within(dialog).getByText('Not connected')).toBeDefined();

  await user.click(within(dialog).getByRole('textbox', { name: /^Scopes/ }));
  await user.paste('read');
  await user.keyboard('{Enter}');
  await user.click(within(dialog).getByRole('button', { name: '+ Add parameter' }));
  await fill(user, within(dialog).getByRole('textbox', { name: 'Parameter 1 name' }), 'prompt');
  await fill(user, within(dialog).getByRole('textbox', { name: 'Parameter 1 value' }), 'consent');
  await user.click(within(dialog).getByRole('button', { name: 'Add and connect' }));

  // saved first, then started, then the tab is sent to the provider
  await within(dialog).findByText(/Waiting for you to sign in at/);
  expect(lastBody(hub.requests, 'POST', '/mcp-servers')).toEqual({
    name: 'linear',
    url: 'https://mcp.linear.app/mcp',
    oauthSettings: {
      scope: 'read',
      extraParams: { prompt: 'consent' },
      authorizeUrl: null,
      tokenUrl: null,
      registrationUrl: null,
      tokenPath: null,
    },
  });
  expect(lastBody(hub.requests, 'POST', '/mcp-servers/1/oauth/start')).toEqual({});
  expect(windows.tabs).toHaveLength(1);
  expect(windows.tabs[0]?.href).toBe(hub.authorizeUrl);
  expect(windows.tabs[0]?.opener).toBeNull();
  expect(
    within(dialog).getByRole('button', { name: 'Connecting…' }).getAttribute('aria-disabled'),
  ).toBe('true');
  expect(
    within(dialog).getByRole('button', { name: 'Save server' }).getAttribute('aria-disabled'),
  ).toBe('true');
  expect(within(dialog).getByRole('heading', { name: 'Edit linear' })).toBeDefined();

  // the callback finishes in the other tab: the pushed row ends the wait with no polling
  await hub.callback(
    1,
    { ok: true, reason: null, detail: null },
    {
      auth: 'oauth',
      hasKey: false,
      oauthClientId: 'hub-registered',
    },
  );
  await within(dialog).findByText(/^Connected/);
  expect(within(dialog).getByRole('button', { name: 'Reconnect' })).toBeDefined();
  expect(
    within(dialog).getByRole('button', { name: 'Save server' }).getAttribute('aria-disabled'),
  ).toBe('false');
  expect(within(dialog).queryByRole('button', { name: /^(Save|Add) and connect/ })).toBeNull();
  expect(within(cardOf('linear')).getByText('OAuth connected')).toBeDefined();
});

// Bug: the client secret typed for a Connect is saved by Save, shown again after it, or sent
// anywhere but the start request (the hub stores it only when the Connect succeeds). Tier: High
// (a secret on the wire).
test('the client ID and secret go only to the start request, and never come back', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub();
  render(<McpHarness transport={hub.transport} />);

  const dialog = await addLinear(user);
  await fill(user, within(dialog).getByRole('textbox', { name: /^Client ID/ }), 'app-123');
  await fill(user, within(dialog).getByLabelText(/^Client secret/), 'cs_super_secret');
  await user.click(within(dialog).getByRole('button', { name: 'Add and connect' }));
  await within(dialog).findByText(/Waiting for you to sign in at/);

  expect(lastBody(hub.requests, 'POST', '/mcp-servers/1/oauth/start')).toEqual({
    clientId: 'app-123',
    clientSecret: 'cs_super_secret',
  });
  const saved = JSON.stringify(lastBody(hub.requests, 'POST', '/mcp-servers'));
  expect(saved).not.toContain('cs_super_secret');
  expect(saved).not.toContain('app-123');
  await hub.callback(
    1,
    { ok: true, reason: null, detail: null },
    { auth: 'oauth', oauthClientId: 'app-123', oauthClientSecretHeld: true },
  );
  expect(document.body.textContent).not.toContain('cs_super_secret');
  // once held, the secret is a sealed row with Replace and Remove, as the API key is
  const sealed = await within(dialog).findByRole('group', { name: 'Client secret' });
  expect(within(sealed).getByText('Secret set · sealed, never shown again')).toBeDefined();
});

// Bug: a failed Connect leaves the row on "Waiting", shows a made-up message instead of the
// provider's words, or leaves the primary button on Save and connect. Tier: Medium.
test('a failed Connect shows the provider’s words and offers to try again', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub([
    mcpServerView(1, {
      name: 'linear',
      url: 'https://mcp.linear.app/mcp',
      hasKey: false,
      auth: 'none',
      oauthSettings: {
        scope: null,
        extraParams: {},
        authorizeUrl: null,
        tokenUrl: null,
        registrationUrl: null,
        tokenPath: null,
      },
    }),
  ]);
  render(<McpHarness transport={hub.transport} />);

  const dialog = await openDialog(user, 'linear');
  expect(
    within(dialog).getByRole('radio', { name: 'OAuth sign-in' }).getAttribute('aria-checked'),
  ).toBe('true');
  await user.click(within(dialog).getByRole('button', { name: 'Save and connect' }));
  await within(dialog).findByText(/Waiting for you to sign in at/);

  await hub.callback(1, {
    ok: false,
    reason: 'token_refused',
    detail: 'invalid_scope: The requested scope “admin” is not allowed for this application.',
  });
  await within(dialog).findByText(/The sign-in failed\. mcp\.linear\.app said:/);
  expect(within(dialog).getByText(/invalid_scope/)).toBeDefined();
  expect(within(dialog).getByRole('button', { name: 'Save and try again' })).toBeDefined();
  expect(within(cardOf('linear')).getByText('OAuth failed')).toBeDefined();
});

// Bug: abandoning the provider's tab leaves the dialog waiting for ever, or Stop waiting leaves it
// stuck. Tier: Medium.
test('the wait ends after the hub’s 10 minutes, and Stop waiting returns to Not connected', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub([
    mcpServerView(1, {
      name: 'linear',
      url: 'https://mcp.linear.app/mcp',
      hasKey: false,
      auth: 'none',
      oauthSettings: {
        scope: null,
        extraParams: {},
        authorizeUrl: null,
        tokenUrl: null,
        registrationUrl: null,
        tokenPath: null,
      },
    }),
  ]);
  render(<McpHarness transport={hub.transport} />);

  let dialog = await openDialog(user, 'linear');
  await user.click(within(dialog).getByRole('button', { name: 'Save and connect' }));
  await within(dialog).findByText(/Waiting for you to sign in at/);
  await user.click(within(dialog).getByRole('button', { name: 'Stop waiting' }));
  await within(dialog).findByText('Not connected');

  jest.useFakeTimers();
  const userOnFakeClock = userEvent.setup({ delay: null, advanceTimers: jest.advanceTimersByTime });
  hub.pendingUntil = new Date(Date.now() + 10 * 60_000).toISOString();
  await userOnFakeClock.click(within(dialog).getByRole('button', { name: 'Close' }));
  dialog = await openDialog(userOnFakeClock, 'linear');
  await advanceFakeClockLettingHubAnswer(0);
  expect(within(dialog).getByText(/Waiting for you to sign in at/)).toBeDefined();
  await advanceFakeClockLettingHubAnswer(10 * 60_000 - 1_000);
  expect(within(dialog).queryByText('You did not finish signing in within 10 minutes.')).toBeNull();
  await advanceFakeClockLettingHubAnswer(1_000);
  expect(
    within(dialog).getByText('You did not finish signing in within 10 minutes.'),
  ).toBeDefined();
  expect(within(dialog).getByRole('button', { name: 'Save and try again' })).toBeDefined();
});

// Bug: with discovery finding nothing the two addresses are not asked for, are accepted when they
// are not https, or Connect goes ahead without them. Tier: Medium.
test('with no discovery the sign-in addresses are asked for, checked, and saved', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub();
  hub.discoveries.set('tools.acme-internal.io', { found: false });
  render(<McpHarness transport={hub.transport} />);

  await openAddServer(user, 'Add a server or database');
  await fill(user, screen.getByRole('textbox', { name: 'Name' }), 'acme_tools');
  await fill(
    user,
    screen.getByRole('textbox', { name: 'Address' }),
    'https://tools.acme-internal.io/mcp',
  );
  await user.click(screen.getByRole('radio', { name: 'OAuth sign-in' }));
  const dialog = screen.getByRole('dialog', { name: 'Add MCP server' });
  await within(dialog).findByText(/No OAuth details found at/);
  // not found: the client ID is not optional, and the two addresses show
  expect(within(dialog).getByRole('textbox', { name: 'Client ID' })).toBeDefined();

  const authorize = within(dialog).getByRole('textbox', { name: 'Authorize URL' });
  await fill(user, authorize, 'auth.acme-internal.io/oauth/authorize');
  await user.tab();
  expect(await within(dialog).findAllByText(/needs to be an https address/)).toHaveLength(1);
  // the foot says why Save and Connect are held as soon as the field error shows, as drawn
  expect(
    within(dialog).getByText(/The Authorize URL needs fixing before the hub can save/),
  ).toBeDefined();
  await user.click(within(dialog).getByRole('button', { name: 'Add and connect' }));
  expect(
    hub.requests.some((request) => request.method === 'POST' && request.path === '/mcp-servers'),
  ).toBe(false);
  expect(within(dialog).getByText(/The Authorize URL and Token URL need fixing/)).toBeDefined();
  expect(within(dialog).getByText(/Needed: enter the client ID/)).toBeDefined();

  await fill(user, authorize, 'https://auth.acme-internal.io/oauth/authorize');
  await fill(
    user,
    within(dialog).getByRole('textbox', { name: 'Token URL' }),
    'https://auth.acme-internal.io/oauth/token',
  );
  await fill(user, within(dialog).getByRole('textbox', { name: 'Client ID' }), 'hub-6f2c1a9e');
  await user.click(within(dialog).getByRole('button', { name: 'Add and connect' }));
  await within(dialog).findByText(/Waiting for you to sign in at/);
  expect(lastBody(hub.requests, 'POST', '/mcp-servers')).toEqual({
    name: 'acme_tools',
    url: 'https://tools.acme-internal.io/mcp',
    oauthSettings: {
      scope: null,
      extraParams: {},
      authorizeUrl: 'https://auth.acme-internal.io/oauth/authorize',
      tokenUrl: 'https://auth.acme-internal.io/oauth/token',
      registrationUrl: null,
      tokenPath: null,
    },
  });
  expect(lastBody(hub.requests, 'POST', '/mcp-servers/1/oauth/start')).toEqual({
    clientId: 'hub-6f2c1a9e',
  });
});

// Bug: the hub refuses to start (no client ID, no registration) and the dialog says nothing, or
// still opens a tab. Tier: Medium.
test('a refused start is shown in the foot and opens nothing', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub();
  hub.startRefusal = 'Cannot start: the server offers no dynamic client registration.';
  render(<McpHarness transport={hub.transport} />);

  const dialog = await addLinear(user);
  await user.click(within(dialog).getByRole('button', { name: 'Add and connect' }));
  await within(dialog).findByText(
    'Cannot start: the server offers no dynamic client registration.',
  );
  expect(windows.tabs.every((tab) => tab.closed)).toBe(true);
  expect(within(dialog).getByText('Not connected')).toBeDefined();
  // the draft was saved: the card exists and the dialog is now that server's
  expect(await waitFor(() => cardOf('linear'))).toBeDefined();
  expect(within(dialog).getByRole('button', { name: 'Save and connect' })).toBeDefined();
});

// Bug: a connected server's dialog shows no expiry or sign-in time, Disconnect applies at once
// instead of on Save, or Save sends the sign-in when nothing changed. Tier: Medium.
test('a connected server shows its expiry, and Disconnect is applied on Save', async () => {
  const user = userEvent.setup({ delay: null });
  const expires = new Date(Date.now() + 3_600_000);
  const hub = fakeMcpHub([
    connectedServer({ oauthExpiresAt: expires.toISOString(), oauthRenewable: true }),
  ]);
  render(<McpHarness transport={hub.transport} />);

  const dialog = await openDialog(user, 'linear');
  const row = within(dialog).getByRole('group', { name: 'Connection' });
  expect(within(row).getByText(/^Connected · access token valid until /)).toBeDefined();
  expect(within(row).getByText(/Signed in 2 Dec at /)).toBeDefined();
  // nothing changed: Save is off and Connect is not offered
  expect(within(dialog).getByRole('button', { name: 'Save server' }).hasAttribute('disabled')).toBe(
    true,
  );

  await user.click(within(row).getByRole('button', { name: 'Disconnect' }));
  within(row).getByText(/The sign-in is removed when you save/);
  expect(hub.requests.some((request) => request.method === 'PATCH')).toBe(false);
  await user.click(within(row).getByRole('button', { name: 'Keep the sign-in' }));
  await user.click(within(row).getByRole('button', { name: 'Disconnect' }));
  await user.click(within(dialog).getByRole('button', { name: 'Save server' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(lastBody(hub.requests, 'PATCH', '/mcp-servers/1')).toEqual({ oauth: null });
});

// Bug: an access token the provider stopped renewing still reads Connected, in the dialog or on the
// card. Tier: Medium.
test('an expired sign-in says so in the dialog and on the card', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub([
    connectedServer({ oauthExpiresAt: '2026-11-30T09:12:00.000Z', oauthRenewable: false }),
  ]);
  render(<McpHarness transport={hub.transport} />);

  expect(await waitFor(() => within(cardOf('linear')).getByText('OAuth expired'))).toBeDefined();
  const dialog = await openDialog(user, 'linear');
  expect(within(dialog).getByText(/^Sign-in expired 30 Nov at /)).toBeDefined();
  expect(within(dialog).getByRole('button', { name: 'Save and connect again' })).toBeDefined();
});

// Bug: the provider's callback lands on /settings/mcp and the owner sees nothing of the result.
// Tier: Medium.
test('the callback’s redirect shows its result: the server’s dialog, or a notice with no server', async () => {
  const hub = fakeMcpHub([connectedServer()]);
  render(<McpHarness transport={hub.transport} entry="/settings/mcp?oauth=connected&server=1" />);
  const dialog = await screen.findByRole('dialog', { name: 'Edit linear' });
  expect(within(dialog).getByText(/^Connected/)).toBeDefined();
  cleanup();

  render(
    <McpHarness
      transport={fakeMcpHub([connectedServer()]).transport}
      entry="/settings/mcp?oauth=failed&reason=state_invalid"
    />,
  );
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('This sign-in link is unknown, already used or expired');
  expect(screen.queryByRole('dialog')).toBeNull();
});

// Bug: a lookup the hub answers with a 502 reads as the hub itself failing ("not confirmed, reload"),
// hiding the sentence that says the server could not be reached. Tier: Medium (an error path).
test('a failed discovery lookup shows the hub’s own sentence, not a generic hub error', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub();
  hub.discoverFailure = 'Cannot discover: could not reach the server to read its OAuth metadata';
  render(<McpHarness transport={hub.transport} />);

  const dialog = await addLinear(user);
  const notice = await within(dialog).findByText(/Could not look for a sign-in at/);
  expect(notice.textContent).toContain('could not reach the server to read its OAuth metadata.');
  expect(notice.textContent).not.toContain('The hub hit an error');
});

// Bug: the callback of a failed reconnect opens the dialog of a server whose old sign-in still works,
// and the dialog says Connected, so the failure the owner just saw is lost. Tier: Medium.
test('a failed callback for a connected server shows the failure in its dialog', async () => {
  const hub = fakeMcpHub([
    connectedServer({
      oauthConnectResult: {
        at: '2026-12-02T14:50:00.000Z',
        ok: false,
        reason: 'token_refused',
        detail: null,
      },
    }),
  ]);
  render(
    <McpHarness
      transport={hub.transport}
      entry="/settings/mcp?oauth=failed&reason=token_refused&server=1"
    />,
  );
  const dialog = await screen.findByRole('dialog', { name: 'Edit linear' });
  expect(within(dialog).getByText(/The provider refused/)).toBeDefined();
  expect(within(dialog).queryByText(/^Connected/)).toBeNull();
});

// Bug: reopening the dialog soon after a Connect finished reads the status the cache kept from
// while it was open, so the row says Waiting until the 10 minutes run out. Tier: Medium.
test('a dialog reopened after a Connect finished does not wait for it again', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub([connectedServer()]);
  hub.pendingUntil = new Date(Date.now() + 5 * 60_000).toISOString();
  render(<McpHarness transport={hub.transport} />);

  let dialog = await openDialog(user, 'linear');
  await within(dialog).findByText(/Waiting for you to sign in at/);
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  hub.pendingUntil = null;
  dialog = await openDialog(user, 'linear');
  await within(dialog).findByText(/^Connected/);
  expect(within(dialog).queryByText(/Waiting for you to sign in at/)).toBeNull();
});

// Bug: the "Connecting…" button only looks disabled (aria-disabled does not stop a click), so a
// second press starts a second Connect: a second state at the hub and a second provider tab, and
// only the last one's callback can finish. Tier: Medium.
test('pressing Connecting… while a Connect is open starts nothing', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub();
  render(<McpHarness transport={hub.transport} />);

  const dialog = await addLinear(user);
  await user.click(within(dialog).getByRole('button', { name: 'Add and connect' }));
  await within(dialog).findByText(/Waiting for you to sign in at/);
  const startsBefore = hub.requests.filter((request) => request.path.endsWith('/oauth/start'));
  expect(startsBefore).toHaveLength(1);

  await user.click(within(dialog).getByRole('button', { name: 'Connecting…' }));
  await within(dialog).findByText(/Waiting for you to sign in at/);

  expect(hub.requests.filter((request) => request.path.endsWith('/oauth/start'))).toHaveLength(1);
  expect(windows.tabs).toHaveLength(1);
});

// Bug: a lookup the hub could not make (a 502) is remembered as asked, so leaving the Address field
// again never retries it, and a server that does offer a sign-in keeps asking for a client ID.
// Tier: Medium.
test('a failed discovery lookup is asked again when the Address field is left again', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub();
  hub.discoverFailure = 'Cannot discover: could not reach the server to read its OAuth metadata';
  render(<McpHarness transport={hub.transport} />);

  const dialog = await addLinear(user);
  await within(dialog).findByText(/Could not look for a sign-in at/);

  hub.discoverFailure = null;
  await user.click(screen.getByRole('textbox', { name: 'Address' }));
  await user.tab();
  await within(dialog).findByText(/Found the sign-in at/);
  expect(within(dialog).queryByText(/Could not look for a sign-in at/)).toBeNull();
});

// Bug: Remove secret clears nothing on the hub, or applies before Save. Tier: Medium (a secret the
// hub holds).
test('Remove secret is applied on Save', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub([connectedServer({ oauthClientSecretHeld: true })]);
  render(<McpHarness transport={hub.transport} />);

  const dialog = await openDialog(user, 'linear');
  const listReads = (): number =>
    hub.requests.filter((request) => request.method === 'GET' && request.path === '/mcp-servers')
      .length;
  await user.click(within(dialog).getByRole('button', { name: 'Remove secret' }));
  expect(hub.requests.some((request) => request.method === 'DELETE')).toBe(false);
  within(dialog).getByText(/The secret is removed when you save/);
  const readsBeforeSave = listReads();
  await user.click(within(dialog).getByRole('button', { name: 'Save server' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(
    hub.requests.some(
      (request) =>
        request.method === 'DELETE' && request.path === '/mcp-servers/1/oauth/client-secret',
    ),
  ).toBe(true);
  // the answer is the whole row, swapped in: no read of the list follows (transport-and-state)
  expect(listReads()).toBe(readsBeforeSave);
});

// Bug: switching from a key to OAuth drops the working key before the Connect succeeds, or leaves
// OAuth when "No key" is chosen. Tier: Medium (a switch between two secrets).
test('choosing OAuth keeps the key until the Connect succeeds; No key clears an OAuth sign-in', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub([mcpServerView(1, { name: 'slack' }), connectedServer({}, 2)]);
  render(<McpHarness transport={hub.transport} />);

  let dialog = await openDialog(user, 'slack');
  await user.click(within(dialog).getByRole('radio', { name: 'OAuth sign-in' }));
  // nothing to save: the key stays, and Save is off until a setting changes
  expect(within(dialog).getByRole('button', { name: 'Save server' }).hasAttribute('disabled')).toBe(
    true,
  );
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(hub.requests.some((request) => request.method === 'PATCH')).toBe(false);
  expect(within(cardOf('slack')).getByText('key set')).toBeDefined();

  dialog = await openDialog(user, 'linear');
  await user.click(within(dialog).getByRole('radio', { name: 'No key' }));
  await user.click(within(dialog).getByRole('button', { name: 'Save server' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(lastBody(hub.requests, 'PATCH', '/mcp-servers/2')).toEqual({ oauth: null });
  // the hub keeps the settings and the last result, so the card still reads as an OAuth setup
  expect(within(cardOf('linear')).getByText('OAuth not connected')).toBeDefined();
});

// Bug: Slack cannot connect because there is nowhere to enter the token path; Advanced hides a saved
// value; a Registration URL does not make the client ID optional; its format is not checked.
// Tier: Medium (settings a provider needs).
test('Advanced holds token path and registration URL, opens on a saved value, and frees the client ID', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeMcpHub();
  hub.discoveries.set('slack.com', { found: false });
  render(<McpHarness transport={hub.transport} />);

  await openAddServer(user, 'Add a server or database');
  await fill(user, screen.getByRole('textbox', { name: 'Name' }), 'slack');
  await fill(user, screen.getByRole('textbox', { name: 'Address' }), 'https://slack.com/mcp');
  await user.click(screen.getByRole('radio', { name: 'OAuth sign-in' }));
  const dialog = screen.getByRole('dialog', { name: 'Add MCP server' });
  await within(dialog).findByText(/No OAuth details found at/);

  // closed, and says what is inside
  // not found: the client ID is needed, until a Registration URL is filled in (below)
  expect(within(dialog).getByRole('textbox', { name: 'Client ID' })).toBeDefined();
  const toggle = within(dialog).getByRole('button', { name: /^Advanced/ });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(toggle.textContent).toContain('token path, registration URL');
  expect(within(dialog).queryByRole('textbox', { name: /^Token path/ })).toBeNull();
  await user.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');

  await fill(user, within(dialog).getByRole('textbox', { name: /^Token path/ }), 'authed_user');
  expect(toggle.textContent).toContain('token path set');
  const registration = within(dialog).getByRole('textbox', { name: /^Registration URL/ });
  await fill(user, registration, 'http://slack.com/register');
  await user.tab();
  expect(await within(dialog).findByText(/needs to be an https address/)).toBeDefined();

  // a Registration URL says the hub can register itself, so the client ID is optional
  expect(within(dialog).getByRole('textbox', { name: /^Client ID \(optional\)/ })).toBeDefined();
  await fill(user, registration, 'https://slack.com/register');

  await fill(
    user,
    within(dialog).getByRole('textbox', { name: 'Authorize URL' }),
    'https://slack.com/oauth/authorize',
  );
  await fill(
    user,
    within(dialog).getByRole('textbox', { name: 'Token URL' }),
    'https://slack.com/api/oauth.token',
  );
  await user.click(within(dialog).getByRole('button', { name: 'Add server' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(lastBody(hub.requests, 'POST', '/mcp-servers')).toEqual({
    name: 'slack',
    url: 'https://slack.com/mcp',
    oauthSettings: {
      scope: null,
      extraParams: {},
      authorizeUrl: 'https://slack.com/oauth/authorize',
      tokenUrl: 'https://slack.com/api/oauth.token',
      registrationUrl: 'https://slack.com/register',
      tokenPath: 'authed_user',
    },
  });

  // a saved value opens Advanced by itself
  const reopened = await openDialog(user, 'slack');
  expect(
    within(reopened)
      .getByRole('button', { name: /^Advanced/ })
      .getAttribute('aria-expanded'),
  ).toBe('true');
  expect(within(reopened).getByDisplayValue('authed_user')).toBeDefined();
});
