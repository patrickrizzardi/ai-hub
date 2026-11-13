import type { ServerRow } from '../api/types';

/**
 * Where a server's host key stands. `changed` wins: a connect saw a different key, the hub cleared
 * the confirmation, and the server is blocked for every agent until the user confirms the new one.
 * `unconfirmed` is a key never confirmed (or cleared by an edit of host or port).
 */
export type HostKeyState = 'changed' | 'confirmed' | 'unconfirmed';

export const hostKeyState = (server: ServerRow): HostKeyState => {
  if (server.hostKeyChangedAt !== undefined && server.hostKeyChangedAt !== null) {
    return 'changed';
  }
  return server.hostKeyConfirmedAt === null ? 'unconfirmed' : 'confirmed';
};

export const loginOf = (server: ServerRow): string => `${server.sshUser}@${server.host}`;

/** "SHA256:q8Xb1fKz…T2wE": enough of a fingerprint to tell keys apart in a table cell. */
export const shortFingerprint = (fingerprint: string): string =>
  fingerprint.length > 24 ? `${fingerprint.slice(0, 18)}…${fingerprint.slice(-4)}` : fingerprint;

/**
 * The SHA256 fingerprint of a known-hosts style key line (`ssh-ed25519 AAAA… comment`), in the form
 * `ssh-keygen -l` prints, or null when the line has no readable key. It lets a changed host key
 * show the key that was confirmed before beside the one offered now. O(n) time, n the line's length.
 */
export const hostKeyFingerprint = async (line: string): Promise<string | null> => {
  const [, encoded] = line.trim().split(/\s+/u);
  if (encoded === undefined) {
    return null;
  }
  try {
    const raw = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', raw));
    const base64 = btoa(String.fromCharCode(...digest)).replace(/=+$/u, '');
    return `SHA256:${base64}`;
  } catch {
    return null;
  }
};
