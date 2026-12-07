import type {
  McpOAuthSettings,
  McpSsh,
  McpOAuthStart,
  McpServerCreate,
  McpServerPatch,
  McpServerView,
} from '@shared/validation/McpServer';

/** What the dialog does with a stored key or client secret: leave it, type a replacement, remove it. */
export type KeyChoice = 'keep' | 'replace' | 'remove';

/** How the hub signs in to the server: no key, an API key, or an OAuth sign-in. */
export type AuthChoice = McpServerView['auth'];

/** One extra authorize parameter as typed; `rowId` keeps a row's identity while its name is edited. */
export interface ExtraParamRow {
  readonly rowId: number;
  readonly name: string;
  readonly value: string;
}

/** Where the server runs: hosted at an https address, or on one of the owner's SSH servers. */
export type PlaceChoice = 'hosted' | 'ssh';

export interface McpDraft {
  readonly name: string;
  readonly place: PlaceChoice;
  readonly url: string;
  /** The SSH server picked, its id as text; '' while none is picked. */
  readonly sshServerId: string;
  /** The port on that server's loopback, as typed. */
  readonly sshPort: string;
  /** The MCP endpoint's path on it, as typed ("/mcp"). */
  readonly sshPath: string;
  readonly auth: AuthChoice;
  /** The key typed in the password field: a new server's key, or a replacement. */
  readonly newKey: string;
  readonly keyChoice: KeyChoice;
  readonly clientId: string;
  /** The client secret typed in the password field: a new one, or a replacement. */
  readonly clientSecret: string;
  readonly secretChoice: KeyChoice;
  readonly scopes: ReadonlyArray<string>;
  readonly extraParams: ReadonlyArray<ExtraParamRow>;
  readonly authorizeUrl: string;
  readonly tokenUrl: string;
  /** Where the tokens sit in the provider's token reply, as a dotted path (Advanced). */
  readonly tokenPath: string;
  /** Where the hub registers itself as a client, for a server that publishes none (Advanced). */
  readonly registrationUrl: string;
  /** Disconnect was pressed: the sign-in is removed when the draft is saved. */
  readonly disconnect: boolean;
}

/**
 * Whether the dialog opens on the OAuth choice: the server signs in with OAuth, or the owner has
 * begun setting it up (settings saved, or a Connect that came back). A server not yet connected
 * reads as `auth: 'none'` in the view, so the choice cannot come from `auth` alone.
 */
export const opensOnOauth = (server: McpServerView): boolean =>
  server.auth === 'oauth' || server.oauthSettings !== null || server.oauthConnectResult !== null;

/*
 * What saving the draft sends. The server trims and checks every field and is the authority; this
 * only trims what it compares and says whether there is anything to send.
 */

const noSettings: McpOAuthSettings = {
  scope: null,
  extraParams: {},
  authorizeUrl: null,
  tokenUrl: null,
  registrationUrl: null,
  tokenPath: null,
};

/**
 * The place the draft names on an SSH server, or null while a field is empty. The port goes out as
 * the number typed, so a non-number reaches the hub, which names the field; the hub is the authority.
 */
const sshOf = (draft: McpDraft): McpSsh | null => {
  const portText = draft.sshPort.trim();
  const pathText = draft.sshPath.trim();
  if (draft.sshServerId === '' || portText === '' || pathText === '') {
    return null;
  }
  return { serverId: Number(draft.sshServerId), port: Number(portText), path: pathText };
};

const sameSsh = (a: McpSsh, b: McpSsh): boolean =>
  a.serverId === b.serverId && a.port === b.port && a.path === b.path;

const blankToNull = (text: string): string | null => (text.trim() === '' ? null : text.trim());

/**
 * The settings the draft would save. The two sign-in addresses go out only while their fields are
 * shown (`addressesShown`: discovery found none). A row with no name is dropped, as the screen says.
 */
export const oauthSettingsOf = (draft: McpDraft, addressesShown: boolean): McpOAuthSettings => ({
  scope: draft.scopes.length === 0 ? null : draft.scopes.join(' '),
  extraParams: Object.fromEntries(
    draft.extraParams
      .filter((row) => row.name.trim() !== '')
      .map((row) => [row.name.trim(), row.value]),
  ),
  authorizeUrl: addressesShown ? blankToNull(draft.authorizeUrl) : null,
  tokenUrl: addressesShown ? blankToNull(draft.tokenUrl) : null,
  registrationUrl: blankToNull(draft.registrationUrl),
  tokenPath: blankToNull(draft.tokenPath),
});

const sameSettings = (a: McpOAuthSettings, b: McpOAuthSettings): boolean =>
  JSON.stringify([
    a.scope,
    Object.entries(a.extraParams),
    a.authorizeUrl,
    a.tokenUrl,
    a.registrationUrl,
    a.tokenPath,
  ]) ===
  JSON.stringify([
    b.scope,
    Object.entries(b.extraParams),
    b.authorizeUrl,
    b.tokenUrl,
    b.registrationUrl,
    b.tokenPath,
  ]);

/**
 * `oauthSettings` for a save: only when the OAuth choice is on and they differ from what is stored.
 * A new server, or a keyless one the hub does not yet know as an OAuth one, always gets them, even
 * all empty: that is how the hub keeps the choice for a server saved before it is connected (its
 * card then reads "OAuth not connected" rather than "no key"). A server with a working key keeps
 * the key as it is until a Connect succeeds, so the switch alone saves nothing.
 */
const settingsPatchOf = (
  stored: McpServerView | null,
  draft: McpDraft,
  addressesShown: boolean,
): { oauthSettings: McpOAuthSettings } | Record<string, never> => {
  if (draft.auth !== 'oauth') {
    return {};
  }
  const settings = oauthSettingsOf(draft, addressesShown);
  const nothingToRemember = stored !== null && (stored.auth === 'key' || opensOnOauth(stored));
  return nothingToRemember && sameSettings(settings, stored.oauthSettings ?? noSettings)
    ? {}
    : { oauthSettings: settings };
};

/**
 * A new server needs a name and an address, or a place on an SSH server (which takes no key or
 * sign-in); the key is sent only when one was typed.
 */
export const createBodyOf = (draft: McpDraft, addressesShown: boolean): McpServerCreate | null => {
  const nameText = draft.name.trim();
  const urlText = draft.url.trim();
  if (draft.place === 'ssh') {
    const ssh = sshOf(draft);
    return nameText === '' || ssh === null ? null : { name: nameText, ssh };
  }
  if (nameText === '' || urlText === '') {
    return null;
  }
  const base = { name: nameText, url: urlText };
  if (draft.auth === 'oauth') {
    return { ...base, ...settingsPatchOf(null, draft, addressesShown) };
  }
  const keyText = draft.newKey.trim();
  return draft.auth === 'key' && keyText !== '' ? { ...base, apiKey: keyText } : base;
};

/** The sign-in fields of an edit: what switching to, or changing, the chosen sign-in sends. */
const authPatchOf = (stored: McpServerView, draft: McpDraft): McpServerPatch => {
  const keyText = draft.newKey.trim();
  if (draft.auth === 'none') {
    if (stored.auth === 'key') {
      return { apiKey: null };
    }
    return stored.auth === 'oauth' ? { oauth: null } : {};
  }
  if (draft.auth === 'oauth') {
    // a key is dropped by the hub when the Connect succeeds, never before: it still works until then
    return draft.disconnect && stored.auth === 'oauth' ? { oauth: null } : {};
  }
  if (stored.auth === 'key') {
    if (draft.keyChoice === 'remove') {
      return { apiKey: null };
    }
    return draft.keyChoice === 'replace' && keyText !== '' ? { apiKey: keyText } : {};
  }
  if (keyText === '') {
    return {};
  }
  return stored.auth === 'oauth' ? { apiKey: keyText, oauth: null } : { apiKey: keyText };
};

/**
 * An edit sends only the fields that differ from the stored server, or null when none does.
 * `apiKey` a string replaces the key and null removes it; a replacement left empty is no change,
 * and a key typed and then taken back (Remove, Keep) is not sent. Disconnect sends `oauth: null`.
 */
export const patchBodyOf = (
  stored: McpServerView,
  draft: McpDraft,
  addressesShown: boolean,
): McpServerPatch | null => {
  const nameText = draft.name.trim();
  const urlText = draft.url.trim();
  const namePatch = nameText === stored.name || nameText === '' ? {} : { name: nameText };
  if (draft.place === 'ssh') {
    // the hub drops a stored key or sign-in with the `ssh` it saves, so none is sent
    const ssh = sshOf(draft);
    const unchanged = ssh === null || (stored.ssh !== null && sameSsh(stored.ssh, ssh));
    const sshPatch = unchanged ? {} : { ssh };
    const patch: McpServerPatch = { ...namePatch, ...sshPatch };
    return Object.keys(patch).length === 0 ? null : patch;
  }
  // a tunnelled server's `url` is derived, never typed: a typed one always turns it hosted
  const urlChanged = urlText !== '' && (stored.ssh !== null || urlText !== stored.url);
  const patch: McpServerPatch = {
    ...namePatch,
    ...(urlChanged ? { url: urlText } : {}),
    ...authPatchOf(stored, draft),
    ...settingsPatchOf(stored, draft, addressesShown),
  };
  return Object.keys(patch).length === 0 ? null : patch;
};

/** Whether saving removes the client secret the hub holds (a separate request after the save). */
export const removesSecret = (stored: McpServerView | null, draft: McpDraft): boolean =>
  draft.auth === 'oauth' &&
  stored?.oauthClientSecretHeld === true &&
  draft.secretChoice === 'remove';

/**
 * The client for a Connect. The secret is sent only when typed (a held one is the hub's to use, and
 * is used when the ID sent is the one it holds); the ID alone makes a public client. A secret chosen
 * for removal is gone from the hub by the time this is sent, and the field is typed in again after.
 */
export const startBodyOf = (draft: McpDraft): McpOAuthStart => {
  const clientId = draft.clientId.trim();
  const clientSecret = draft.clientSecret.trim();
  return {
    ...(clientId === '' ? {} : { clientId }),
    ...(clientSecret === '' ? {} : { clientSecret }),
  };
};
