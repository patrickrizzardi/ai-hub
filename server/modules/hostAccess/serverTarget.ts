import { failed, succeeded } from './transport';
import type { Result, ServerTarget } from './transport';

/*
 * Checks a ServerTarget before anything is started from it. The values come from a database row a
 * user filled in, and they end up in ssh's argv and in a KnownHostsCommand's environment, so each
 * must be of a closed shape: no value can begin with a dash (an ssh option), hold a space, a quote
 * or a newline, or name more than it says. A field that fails is notConfigured, naming the field.
 */

// cspell:words nistp

const MAX_PORT = 65_535;
const MAX_NAME_LENGTH = 253;
// a hostname, an IPv4 address or an IPv6 address
const ADDRESS_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.:-]*$/;
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const USER_PATTERN = /^[a-z_][a-z0-9_-]{0,31}$/;
const KEY_TYPE_PATTERN = /^(ssh-[a-z0-9]+|ecdsa-sha2-nistp[0-9]+|sk-[a-z0-9@.-]+)$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

export interface PinnedHostKey {
  type: string;
  base64: string;
}

const invalid = (field: string, why: string): Result<never> =>
  failed({ kind: 'notConfigured', detail: `server ${field} ${why}` });

// The pinned key's parts (a trailing comment is dropped), or why the line is not a public key.
export const parseHostKey = (line: string): Result<PinnedHostKey> => {
  const [type, base64] = line.trim().split(/\s+/);
  if (type === undefined || base64 === undefined) {
    return invalid('hostKey', 'must be `<type> <base64>`');
  }
  if (!KEY_TYPE_PATTERN.test(type) || !BASE64_PATTERN.test(base64)) {
    return invalid('hostKey', 'is not a public key line');
  }
  return succeeded({ type, base64 });
};

export const checkTarget = (target: ServerTarget): Result<PinnedHostKey> => {
  if (!ADDRESS_PATTERN.test(target.address) || target.address.length > MAX_NAME_LENGTH) {
    return invalid('address', 'is not a host name or address');
  }
  if (!NAME_PATTERN.test(target.hostKeyAlias) || target.hostKeyAlias.length > MAX_NAME_LENGTH) {
    return invalid('hostKeyAlias', 'is not a host name');
  }
  if (!Number.isInteger(target.port) || target.port < 1 || target.port > MAX_PORT) {
    return invalid('port', `must be a whole number from 1 to ${MAX_PORT}`);
  }
  if (!USER_PATTERN.test(target.sshUser)) return invalid('sshUser', 'is not a user name');
  if (target.hostKey === null) return invalid('hostKey', 'is not pinned yet');
  return parseHostKey(target.hostKey);
};
