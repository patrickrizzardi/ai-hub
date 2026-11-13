import * as v from 'valibot';

import type { ServerCreate } from '@shared/validation/Server';
import {
  SERVER_DEFAULT_PORT,
  SERVER_KEY_MAX_BYTES,
  ServerCreateSchema,
} from '@shared/validation/Server';

/** The fields of the add and edit dialog, in the order the page lists them. */
export const serverFields = ['name', 'host', 'port', 'sshUser', 'privateKey'] as const;
export type ServerField = (typeof serverFields)[number];

/** What the dialog holds while it is open. Everything is text until it is sent. */
export interface ServerDraft {
  readonly name: string;
  readonly host: string;
  readonly port: string;
  readonly sshUser: string;
  /** Write-only: never filled from a server, and dropped with the dialog. */
  readonly privateKey: string;
}

export type ServerProblems = Partial<Record<ServerField, string>>;

export const emptyServerDraft: ServerDraft = {
  name: '',
  host: '',
  port: String(SERVER_DEFAULT_PORT),
  sshUser: '',
  privateKey: '',
};

const privateKeyHeader = '-----BEGIN';

// the first word of a public key line, as `ssh-keygen` writes it (ssh-ed25519, ssh-rsa,
// ecdsa-sha2-nistp256, sk-ssh-ed25519@openssh.com …)
const publicKeyStart = /^(?:ssh-|ecdsa-|sk-)[\w@.-]+\s/u;

/**
 * Why pasted key text is not a private key, or null when it looks like one (or is empty: the key
 * is optional). The check is only quick feedback; the hub reads the key and refuses one it cannot
 * (keyUnreadable, keyEncrypted, keyTypeUnsupported). O(n) time on the text's length.
 */
export const keyProblem = (text: string): string | null => {
  const trimmed = text.trim();
  if (trimmed === '') {
    return null;
  }
  if (publicKeyStart.test(trimmed)) {
    return 'This is a public key (.pub). Paste the private key, the one that starts with "-----BEGIN".';
  }
  if (!trimmed.startsWith(privateKeyHeader)) {
    return 'This is not a private key. Paste the private key, the one that starts with "-----BEGIN".';
  }
  if (new TextEncoder().encode(trimmed).length > SERVER_KEY_MAX_BYTES) {
    return `Must be at most ${SERVER_KEY_MAX_BYTES} bytes`;
  }
  return null;
};

/** `problems` with `field`'s problem set, or cleared when `problem` is undefined. */
export const withProblem = (
  problems: ServerProblems,
  field: ServerField,
  problem: string | undefined,
): ServerProblems => {
  const { [field]: _replaced, ...rest } = problems;
  return problem === undefined ? rest : { ...rest, [field]: problem };
};

/** The port as a number, or NaN for text that is not a whole number, which the schema then names. */
const portNumber = (text: string): number =>
  /^\s*\d+\s*$/u.test(text) ? Number(text) : Number.NaN;

/**
 * Every field's problem at once, in the hub's own words (the shared schema is the one the server
 * runs), keyed by field. The server stays the authority: this is the fast answer before a request.
 * O(fields) time and memory.
 */
export const serverProblems = (draft: ServerDraft): ServerProblems => {
  const problems: ServerProblems = {};
  const result = v.safeParse(ServerCreateSchema, {
    name: draft.name,
    host: draft.host,
    port: portNumber(draft.port),
    sshUser: draft.sshUser,
  });
  for (const issue of result.issues ?? []) {
    const field = issue.path?.[0]?.key;
    if (
      serverFields.some((known) => known === field) &&
      problems[field as ServerField] === undefined
    ) {
      problems[field as ServerField] =
        field === 'port' && Number.isNaN(portNumber(draft.port))
          ? 'Must be a whole number from 1 to 65535'
          : issue.message;
    }
  }
  const key = keyProblem(draft.privateKey);
  if (key !== null) {
    problems.privateKey = key;
  }
  return problems;
};

/** The body a create or update sends: the typed fields, parsed the way the hub parses them. */
export const serverBody = (
  draft: ServerDraft,
): Pick<ServerCreate, 'name' | 'host' | 'port' | 'sshUser'> => ({
  name: draft.name.trim(),
  host: draft.host.trim().toLowerCase(),
  port: portNumber(draft.port),
  sshUser: draft.sshUser,
});
