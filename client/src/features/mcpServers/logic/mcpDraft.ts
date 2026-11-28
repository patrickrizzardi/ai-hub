import type { McpServerCreate, McpServerPatch, McpServerView } from '@shared/validation/McpServer';

/** What the dialog does with a stored key: leave it, type a replacement, or remove it. */
export type KeyChoice = 'keep' | 'replace' | 'remove';

export interface McpDraft {
  readonly name: string;
  readonly url: string;
  /** The key typed in the password field: a new server's key, or a replacement. */
  readonly newKey: string;
  readonly keyChoice: KeyChoice;
}

/*
 * What saving the draft sends. The server trims and checks every field and is the authority; this
 * only trims what it compares and says whether there is anything to send.
 */

/** A new server needs a name and an address; the key is sent only when one was typed. */
export const createBodyOf = ({ name, url, newKey }: McpDraft): McpServerCreate | null => {
  const nameText = name.trim();
  const urlText = url.trim();
  const keyText = newKey.trim();
  if (nameText === '' || urlText === '') {
    return null;
  }
  return { name: nameText, url: urlText, ...(keyText === '' ? {} : { apiKey: keyText }) };
};

/**
 * An edit sends only the fields that differ from the stored server, or null when none does.
 * `apiKey` a string replaces the key and null removes it; a replacement left empty is no change,
 * and a key typed and then taken back (Remove, Keep) is not sent.
 */
export const patchBodyOf = (
  stored: McpServerView,
  { name, url, newKey, keyChoice }: McpDraft,
): McpServerPatch | null => {
  const nameText = name.trim();
  const urlText = url.trim();
  const keyText = newKey.trim();
  const typesKey = keyChoice === 'replace' || !stored.hasKey;
  const patch: McpServerPatch = {
    ...(nameText === stored.name || nameText === '' ? {} : { name: nameText }),
    ...(urlText === stored.url || urlText === '' ? {} : { url: urlText }),
    ...(keyChoice === 'remove' && stored.hasKey ? { apiKey: null } : {}),
    ...(typesKey && keyText !== '' ? { apiKey: keyText } : {}),
  };
  return Object.keys(patch).length === 0 ? null : patch;
};
