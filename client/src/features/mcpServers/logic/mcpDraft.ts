import type {
  McpOAuth,
  McpServerCreate,
  McpServerPatch,
  McpServerView,
} from '@shared/validation/McpServer';

/** What the dialog does with a stored key: leave it, type a replacement, or remove it. */
export type KeyChoice = 'keep' | 'replace' | 'remove';

/** How the hub signs in to the server: no key, an API key, or an OAuth refresh token. */
export type AuthChoice = McpServerView['auth'];

export interface McpDraft {
  readonly name: string;
  readonly url: string;
  readonly auth: AuthChoice;
  /** The key typed in the password field: a new server's key, or a replacement. */
  readonly newKey: string;
  readonly keyChoice: KeyChoice;
  readonly oauth: McpOAuth;
  /** Whether the stored client secret and refresh token are being replaced (the fields are open). */
  readonly oauthReplace: boolean;
}

/*
 * What saving the draft sends. The server trims and checks every field and is the authority; this
 * only trims what it compares and says whether there is anything to send.
 */

interface TrimmedOauth {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly refreshToken: string;
}

const trimmedOauth = ({ clientId, clientSecret, refreshToken }: McpOAuth): TrimmedOauth => ({
  clientId: clientId.trim(),
  clientSecret: clientSecret.trim(),
  refreshToken: refreshToken.trim(),
});

const oauthComplete = ({ clientId, clientSecret, refreshToken }: TrimmedOauth): boolean =>
  clientId !== '' && clientSecret !== '' && refreshToken !== '';

/** Whether the stored OAuth client id was changed, so all three fields must be entered again. */
export const oauthIdChanged = (stored: McpServerView | null, clientId: string): boolean =>
  stored?.auth === 'oauth' && clientId.trim() !== stored.oauthClientId;

/**
 * The OAuth fields as an edit would send them: null when the stored settings are untouched, and
 * the three typed values otherwise (which may still be incomplete: see `oauthIncomplete`).
 */
const oauthChange = (stored: McpServerView | null, draft: McpDraft): TrimmedOauth | null => {
  const typed = trimmedOauth(draft.oauth);
  if (stored?.auth !== 'oauth') {
    return typed;
  }
  const touched =
    oauthIdChanged(stored, typed.clientId) ||
    typed.clientSecret !== '' ||
    typed.refreshToken !== '';
  return touched ? typed : null;
};

/**
 * Whether the OAuth choice is half filled: a new OAuth setup, or a change to any stored field, that
 * lacks one of the three. The dialog says so under the fields, because Save stays off.
 */
export const oauthIncomplete = (stored: McpServerView | null, draft: McpDraft): boolean => {
  if (draft.auth !== 'oauth') {
    return false;
  }
  const change = oauthChange(stored, draft);
  return change !== null && !oauthComplete(change);
};

/**
 * A new server needs a name and an address; the key is sent only when one was typed, and OAuth
 * only when all three fields are filled.
 */
export const createBodyOf = (draft: McpDraft): McpServerCreate | null => {
  const nameText = draft.name.trim();
  const urlText = draft.url.trim();
  if (nameText === '' || urlText === '') {
    return null;
  }
  const base = { name: nameText, url: urlText };
  if (draft.auth === 'oauth') {
    const oauth = trimmedOauth(draft.oauth);
    return oauthComplete(oauth) ? { ...base, oauth } : null;
  }
  const keyText = draft.newKey.trim();
  return draft.auth === 'key' && keyText !== '' ? { ...base, apiKey: keyText } : base;
};

/** The auth fields of an edit: what switching to, or changing, the chosen sign-in sends. */
const authPatchOf = (stored: McpServerView, draft: McpDraft): McpServerPatch | null => {
  const keyText = draft.newKey.trim();
  if (draft.auth === 'none') {
    if (stored.auth === 'key') {
      return { apiKey: null };
    }
    return stored.auth === 'oauth' ? { oauth: null } : {};
  }
  if (draft.auth === 'key') {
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
  }
  const change = oauthChange(stored, draft);
  if (change === null || !oauthComplete(change)) {
    return change === null ? {} : null;
  }
  return stored.auth === 'key' ? { oauth: change, apiKey: null } : { oauth: change };
};

/**
 * An edit sends only the fields that differ from the stored server, or null when none does or the
 * OAuth fields are half filled. `apiKey` a string replaces the key and null removes it; a
 * replacement left empty is no change, and a key typed and then taken back (Remove, Keep) is not
 * sent. Switching between a key and OAuth sends the new one and null for the old one. Changing any
 * OAuth field sends all three.
 */
export const patchBodyOf = (stored: McpServerView, draft: McpDraft): McpServerPatch | null => {
  const nameText = draft.name.trim();
  const urlText = draft.url.trim();
  const auth = authPatchOf(stored, draft);
  if (auth === null) {
    return null;
  }
  const patch: McpServerPatch = {
    ...(nameText === stored.name || nameText === '' ? {} : { name: nameText }),
    ...(urlText === stored.url || urlText === '' ? {} : { url: urlText }),
    ...auth,
  };
  return Object.keys(patch).length === 0 ? null : patch;
};
