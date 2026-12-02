import { expect, test } from 'bun:test';

import type { McpDraft } from './mcpDraft';
import { createBodyOf, patchBodyOf, removesSecret, startBodyOf } from './mcpDraft';
import type { McpServerView } from '@shared/validation/McpServer';

const draft = (over: Partial<McpDraft> = {}): McpDraft => ({
  name: 'linear',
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

// Bug: an empty OAuth setup creates settings (so the card reads as an OAuth setup), or a row with
// no name is sent.
test('an empty OAuth draft saves no settings, and a row with no name is dropped', () => {
  expect(createBodyOf(draft(), true)).toEqual({
    name: 'linear',
    url: 'https://mcp.linear.app/mcp',
  });
  const blankRow = createBodyOf(
    draft({ extraParams: [{ rowId: 1, name: '  ', value: 'x' }] }),
    true,
  );
  expect(blankRow?.oauthSettings).toBeUndefined();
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
test('the client goes only in the start body, and a removed secret is not sent', () => {
  expect(startBodyOf(draft())).toEqual({});
  expect(startBodyOf(draft({ clientId: ' app-1 ', clientSecret: ' cs ' }))).toEqual({
    clientId: 'app-1',
    clientSecret: 'cs',
  });
  expect(
    startBodyOf(draft({ clientId: 'app-1', clientSecret: 'cs', secretChoice: 'remove' })),
  ).toEqual({ clientId: 'app-1' });
  expect(
    JSON.stringify(patchBodyOf(stored(), { ...sameAsStored(), clientSecret: 'cs_x' }, true)),
  ).not.toContain('cs_x');
  expect(
    removesSecret(stored({ oauthClientSecretHeld: true }), draft({ secretChoice: 'remove' })),
  ).toBe(true);
  expect(removesSecret(stored(), draft({ secretChoice: 'remove' }))).toBe(false);
});
