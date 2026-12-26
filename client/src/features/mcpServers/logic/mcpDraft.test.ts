import { expect, test } from 'bun:test';

import type { McpDraft } from './mcpDraft';
import { createBodyOf, patchBodyOf, removesSecret, startBodyOf } from './mcpDraft';
import type { McpServerView } from '@shared/validation/McpServer';

const draft = (over: Partial<McpDraft> = {}): McpDraft => ({
  name: 'linear',
  place: 'hosted',
  sshServerId: '',
  sshPort: '',
  sshPath: '/mcp',
  url: 'https://mcp.linear.app/mcp',
  auth: 'oauth',
  newKey: '',
  keyChoice: 'keep',
  clientId: '',
  clientSecret: '',
  secretChoice: 'keep',
  scopes: [],
  extraParams: [],
  authorizeUrl: '',
  tokenUrl: '',
  tokenPath: '',
  registrationUrl: '',
  disconnect: false,
  ...over,
});

const stored = (over: Partial<McpServerView> = {}): McpServerView => ({
  id: 1,
  name: 'linear',
  url: 'https://mcp.linear.app/mcp',
  ssh: null,
  database: null,
  hasKey: false,
  auth: 'oauth',
  oauthClientId: 'app-1',
  oauthSettings: {
    scope: 'read write',
    extraParams: { prompt: 'consent' },
    authorizeUrl: null,
    tokenUrl: null,
    registrationUrl: null,
    tokenPath: null,
  },
  oauthConnectResult: null,
  oauthClientSecretHeld: false,
  oauthExpiresAt: null,
  oauthRenewable: false,
  testedAt: null,
  testResult: null,
  agentIds: [],
  ...over,
});

const sameAsStored = (): McpDraft =>
  draft({
    clientId: 'app-1',
    scopes: ['read', 'write'],
    extraParams: [{ rowId: 1, name: 'prompt', value: 'consent' }],
  });

// Bug: an untouched OAuth server re-sends its settings on every save, or a change is dropped.
test('an edit sends only what changed, and nothing when nothing did', () => {
  expect(patchBodyOf(stored(), sameAsStored(), true)).toBeNull();
  expect(patchBodyOf(stored(), { ...sameAsStored(), scopes: ['read'] }, true)).toEqual({
    oauthSettings: {
      scope: 'read',
      extraParams: { prompt: 'consent' },
      authorizeUrl: null,
      tokenUrl: null,
      registrationUrl: null,
      tokenPath: null,
    },
  });
});

// Bug: the Advanced values, or the typed sign-in addresses, are lost or sent while discovery found them.
test('the settings carry token path and registration URL, and addresses only while asked for', () => {
  const typed = draft({
    authorizeUrl: ' https://auth.example.com/authorize ',
    tokenUrl: 'https://auth.example.com/token',
    tokenPath: 'authed_user',
    registrationUrl: 'https://auth.example.com/register',
  });
  const asked = createBodyOf(typed, true);
  expect(asked?.oauthSettings).toEqual({
    scope: null,
    extraParams: {},
    authorizeUrl: 'https://auth.example.com/authorize',
    tokenUrl: 'https://auth.example.com/token',
    registrationUrl: 'https://auth.example.com/register',
    tokenPath: 'authed_user',
  });
  const found = createBodyOf(typed, false);
  expect(found?.oauthSettings?.authorizeUrl).toBeNull();
  expect(found?.oauthSettings?.tokenPath).toBe('authed_user');
});

const emptySettings = {
  scope: null,
  extraParams: {},
  authorizeUrl: null,
  tokenUrl: null,
  registrationUrl: null,
  tokenPath: null,
};

// Bug: an OAuth server saved before it is connected loses the OAuth choice (its card reads "no
// key", and the dialog reopens on No key), or a row with no name is sent.
test('an empty OAuth draft still saves its (empty) settings, and a row with no name is dropped', () => {
  expect(createBodyOf(draft(), true)).toEqual({
    name: 'linear',
    url: 'https://mcp.linear.app/mcp',
    oauthSettings: emptySettings,
  });
  const blankRow = createBodyOf(
    draft({ extraParams: [{ rowId: 1, name: '  ', value: 'x' }] }),
    true,
  );
  expect(blankRow?.oauthSettings).toEqual(emptySettings);
});

// Bug: choosing OAuth on a saved server that has no sign-in yet is not remembered by Save.
test('choosing OAuth on a server the hub does not know as OAuth saves the choice, once', () => {
  const plain = stored({ auth: 'none', oauthClientId: null, oauthSettings: null });
  expect(patchBodyOf(plain, draft({ auth: 'oauth' }), true)).toEqual({
    oauthSettings: emptySettings,
  });
  const remembered = stored({ auth: 'none', oauthClientId: null, oauthSettings: emptySettings });
  expect(patchBodyOf(remembered, draft({ auth: 'oauth' }), true)).toBeNull();
});

// Bug: choosing OAuth drops the working key before the Connect succeeds; "No key" leaves OAuth.
test('the sign-in switch sends oauth null for No key and Disconnect, and never drops a key for OAuth', () => {
  expect(patchBodyOf(stored(), { ...sameAsStored(), auth: 'none' }, true)).toEqual({ oauth: null });
  expect(patchBodyOf(stored(), { ...sameAsStored(), disconnect: true }, true)).toEqual({
    oauth: null,
  });
  const keyed = stored({ auth: 'key', hasKey: true, oauthClientId: null, oauthSettings: null });
  expect(patchBodyOf(keyed, draft({ auth: 'oauth' }), true)).toBeNull();
  expect(patchBodyOf(keyed, draft({ auth: 'key', keyChoice: 'remove' }), true)).toEqual({
    apiKey: null,
  });
});

// Bug: the client secret leaves with a save, or a removed one is still sent for the Connect.
test('the client goes only in the start body, and a removed secret is not held, so one typed afterwards is sent', () => {
  expect(startBodyOf(draft())).toEqual({});
  expect(startBodyOf(draft({ clientId: ' app-1 ', clientSecret: ' cs ' }))).toEqual({
    clientId: 'app-1',
    clientSecret: 'cs',
  });
  expect(startBodyOf(draft({ clientId: 'app-1', secretChoice: 'remove' }))).toEqual({
    clientId: 'app-1',
  });
  // typed again after the removal went through (the field is back), it goes with the next Connect
  expect(
    startBodyOf(draft({ clientId: 'app-1', clientSecret: 'cs2', secretChoice: 'remove' })),
  ).toEqual({ clientId: 'app-1', clientSecret: 'cs2' });
  expect(
    JSON.stringify(patchBodyOf(stored(), { ...sameAsStored(), clientSecret: 'cs_x' }, true)),
  ).not.toContain('cs_x');
  expect(
    removesSecret(stored({ oauthClientSecretHeld: true }), draft({ secretChoice: 'remove' })),
  ).toBe(true);
  expect(removesSecret(stored(), draft({ secretChoice: 'remove' }))).toBe(false);
});

const sshDraft = (over: Partial<McpDraft> = {}): McpDraft =>
  draft({ place: 'ssh', url: '', auth: 'none', sshServerId: '4', sshPort: '8000', ...over });

const sshStored = (over: Partial<McpServerView> = {}): McpServerView =>
  stored({
    url: 'http://127.0.0.1:8000/mcp',
    ssh: { serverId: 4, port: 8000, path: '/mcp' },
    auth: 'none',
    oauthClientId: null,
    oauthSettings: null,
    ...over,
  });

// Bug: a server on an SSH server is created with an address, a key or a sign-in the hub refuses
// (400), or with an empty field the owner has not filled. Tier: Medium (the request's shape).
test('a new SSH server sends the place and nothing else, once every field is filled', () => {
  expect(createBodyOf(sshDraft(), true)).toEqual({
    name: 'linear',
    ssh: { serverId: 4, port: 8000, path: '/mcp' },
  });
  // a hosted address and key typed before the switch are left behind
  expect(
    createBodyOf(sshDraft({ url: 'https://x.example/mcp', auth: 'key', newKey: 'secret' }), true),
  ).toEqual({ name: 'linear', ssh: { serverId: 4, port: 8000, path: '/mcp' } });
  expect(createBodyOf(sshDraft({ sshServerId: '' }), true)).toBeNull();
  expect(createBodyOf(sshDraft({ sshPort: ' ' }), true)).toBeNull();
  expect(createBodyOf(sshDraft({ sshPath: '' }), true)).toBeNull();
});

// Bug: an edit resends an unchanged place, or leaves a change out; a port typed as text reaches the
// hub as a string. Tier: Medium.
test('an SSH edit sends the whole place only when a part of it changed', () => {
  expect(patchBodyOf(sshStored(), sshDraft(), true)).toBeNull();
  expect(patchBodyOf(sshStored(), sshDraft({ name: 'unreal' }), true)).toEqual({ name: 'unreal' });
  expect(patchBodyOf(sshStored(), sshDraft({ sshPort: '9000' }), true)).toEqual({
    ssh: { serverId: 4, port: 9000, path: '/mcp' },
  });
  expect(patchBodyOf(sshStored(), sshDraft({ sshServerId: '7', sshPath: '/sse' }), true)).toEqual({
    ssh: { serverId: 7, port: 8000, path: '/sse' },
  });
});

// Bug: switching hosted to SSH sends the key or OAuth settings the hub refuses with the place, and
// switching back sends nothing because the derived address looks unchanged. Tier: Medium.
test('switching between hosted and SSH sends the new place only', () => {
  const hosted = stored({ auth: 'key', hasKey: true, oauthSettings: null, oauthClientId: null });
  expect(patchBodyOf(hosted, sshDraft({ auth: 'key' }), true)).toEqual({
    ssh: { serverId: 4, port: 8000, path: '/mcp' },
  });
  const tunnelled = sshStored();
  expect(
    patchBodyOf(
      tunnelled,
      draft({ url: 'https://mcp.example.com/mcp', auth: 'none', place: 'hosted' }),
      true,
    ),
  ).toEqual({ url: 'https://mcp.example.com/mcp' });
  // back to hosted with no address typed yet: nothing to save
  expect(
    patchBodyOf(tunnelled, draft({ url: '', auth: 'none', place: 'hosted' }), true),
  ).toBeNull();
});
