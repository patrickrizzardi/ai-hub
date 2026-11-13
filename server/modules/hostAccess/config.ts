import { stat } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import { failed, succeeded } from './transport';
import type { HostLevel, Result } from './transport';

/*
 * Host access is hub-wide deployment config, like the database password, not a user's secret: it
 * comes from environment variables, read afresh on every call (never once at import, so a test or an
 * operator's change is seen), and the two private keys are files mounted into the server container
 * in a folder outside every agent sandbox (the sandbox sees none of the hub's tree or environment,
 * claude/confine.ts). The hub never copies a key; ssh reads the file in place.
 *
 *   HOST_TRANSPORT            plainSsh (the only value for now); unset means host access is off
 *   HOST_SSH_HOST             the host's name or address
 *   HOST_SSH_PORT             its sshd port
 *   HOST_SSH_OBSERVE_USER     the account the observe level logs in as
 *   HOST_SSH_ADMIN_USER       the account the admin level logs in as
 *   HOST_SSH_HOST_KEY         the pinned host public key: `<type> <base64>`, e.g. `ssh-ed25519 AAAA…`
 *   HOST_SSH_OBSERVE_KEY_FILE path of the observe level's private key, mode 0600 or stricter
 *   HOST_SSH_ADMIN_KEY_FILE   path of the admin level's private key, mode 0600 or stricter
 */

export interface PlainSshSettings {
  host: string;
  port: number;
  users: Record<HostLevel, string>;
  hostKey: { type: string; base64: string };
  keyFiles: Record<HostLevel, string>;
}

const statOrNull = async (path: string): Promise<Stats | null> => {
  try {
    return await stat(path);
  } catch {
    return null;
  }
};

const notConfigured = (detail: string): Result<never> => failed({ kind: 'notConfigured', detail });

const MAX_PORT = 65_535;
// A hostname, an IPv4 address or an IPv6 address; no space, quote, slash or leading dash, so the
// value can never be taken for an ssh option or break out of a config line.
const HOST_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]*$/;
const USER_PATTERN = /^[a-z_][a-z0-9_-]*$/;
const KEY_TYPE_PATTERN = /^(ssh-[a-z0-9]+|ecdsa-sha2-nistp[0-9]+|sk-[a-z0-9@.-]+)$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

type Env = Readonly<Record<string, string | undefined>>;

const required = (env: Env, name: string): Result<string> => {
  const value = env[name];
  if (value === undefined || value.trim() === '') return notConfigured(`${name} is not set`);
  return succeeded(value.trim());
};

const parsePort = (text: string): Result<number> => {
  const port = Number(text);
  if (!/^[0-9]+$/.test(text) || port < 1 || port > MAX_PORT) {
    return notConfigured(`HOST_SSH_PORT must be a port number from 1 to ${MAX_PORT}`);
  }
  return succeeded(port);
};

const parseHostKey = (text: string): Result<{ type: string; base64: string }> => {
  const [type, base64] = text.split(/\s+/);
  if (type === undefined || base64 === undefined) {
    return notConfigured('HOST_SSH_HOST_KEY must be `<type> <base64>`, e.g. ssh-ed25519 AAAA…');
  }
  if (!KEY_TYPE_PATTERN.test(type) || !BASE64_PATTERN.test(base64)) {
    return notConfigured('HOST_SSH_HOST_KEY is not a public key line');
  }
  return succeeded({ type, base64 });
};

/*
 * The settings the environment names, or why host access is not configured. The key files are
 * named here and checked when used (checkKeyFile), as the file may change between calls.
 */
export const readHostSshSettings = (env: Env): Result<PlainSshSettings> => {
  const transport = env['HOST_TRANSPORT'];
  if (transport === undefined || transport === '') {
    return notConfigured('HOST_TRANSPORT is not set');
  }
  if (transport !== 'plainSsh') {
    return notConfigured(`HOST_TRANSPORT '${transport}' is not supported; use plainSsh`);
  }
  const names = [
    'HOST_SSH_HOST',
    'HOST_SSH_PORT',
    'HOST_SSH_OBSERVE_USER',
    'HOST_SSH_ADMIN_USER',
    'HOST_SSH_HOST_KEY',
    'HOST_SSH_OBSERVE_KEY_FILE',
    'HOST_SSH_ADMIN_KEY_FILE',
  ] as const;
  const values: Record<(typeof names)[number], string> = {
    HOST_SSH_HOST: '',
    HOST_SSH_PORT: '',
    HOST_SSH_OBSERVE_USER: '',
    HOST_SSH_ADMIN_USER: '',
    HOST_SSH_HOST_KEY: '',
    HOST_SSH_OBSERVE_KEY_FILE: '',
    HOST_SSH_ADMIN_KEY_FILE: '',
  };
  for (const name of names) {
    const value = required(env, name);
    if (!value.ok) return value;
    values[name] = value.value;
  }
  if (!HOST_PATTERN.test(values.HOST_SSH_HOST)) {
    return notConfigured('HOST_SSH_HOST is not a host name or address');
  }
  for (const name of ['HOST_SSH_OBSERVE_USER', 'HOST_SSH_ADMIN_USER'] as const) {
    if (!USER_PATTERN.test(values[name])) return notConfigured(`${name} is not a user name`);
  }
  const port = parsePort(values.HOST_SSH_PORT);
  if (!port.ok) return port;
  const hostKey = parseHostKey(values.HOST_SSH_HOST_KEY);
  if (!hostKey.ok) return hostKey;
  return succeeded({
    host: values.HOST_SSH_HOST,
    port: port.value,
    users: { observe: values.HOST_SSH_OBSERVE_USER, admin: values.HOST_SSH_ADMIN_USER },
    hostKey: hostKey.value,
    keyFiles: {
      observe: values.HOST_SSH_OBSERVE_KEY_FILE,
      admin: values.HOST_SSH_ADMIN_KEY_FILE,
    },
  });
};

// the permission bits below the owner's three, as a remainder (the lint rules forbid bit masks)
const OWNER_BITS_RANGE = 0o100;
const PERMISSION_BITS_RANGE = 0o1000;

/*
 * The key file of a level, checked on every use: a missing file is notConfigured, one that is not a
 * regular file or that group or others can touch is refused and never used (ssh would refuse it
 * too, but only after the hub had handed a key to a world-readable path).
 */
export const checkKeyFile = async (level: HostLevel, path: string): Promise<Result<string>> => {
  const name = `HOST_SSH_${level.toUpperCase()}_KEY_FILE`;
  const stats = await statOrNull(path);
  if (stats === null) {
    return notConfigured(`${name} (${path}) does not exist or cannot be read`);
  }
  if (!stats.isFile()) return notConfigured(`${name} (${path}) is not a file`);
  if (stats.mode % OWNER_BITS_RANGE !== 0) {
    return failed({
      kind: 'refused',
      detail: `${name} (${path}) is mode ${(stats.mode % PERMISSION_BITS_RANGE).toString(8).padStart(4, '0')}; it must be 0600 or stricter`,
    });
  }
  return succeeded(path);
};
