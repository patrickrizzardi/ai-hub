import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ServerTarget } from '../modules/hostAccess/transport';
import { nativeSshd } from './nativeSshd';

/*
 * The sshd the server-access tests log in to, in one of two modes:
 *  - SSHD_TEST_FIXTURES set (the compose sshd-test service, compose.test.yml, sshd-test/): its
 *    fixtures volume and SSHD_TEST_HOST and SSHD_TEST_PORT, which the server service's environment
 *    gives; SSHD_TEST_OBSERVE_USER, SSHD_TEST_ADMIN_USER and SSHD_TEST_DENIED_USER name the accounts
 *    and default to the service's own. A missing one of the others fails the run with its name.
 *  - otherwise (bun run directly): a throwaway sshd this process starts itself (nativeSshd.ts). It
 *    fails, naming what to install, when there is no sshd.
 * These tests never skip.
 */

export interface SshdFixtures {
  // private keys, as the secrets store would hand them over
  keys: { observe: string; admin: string; stranger: string };
  // the service's host key as a pinned `<type> <base64>` line
  hostKey: string;
  // a valid host key line that is not the service's
  otherHostKey: string;
  users: { observe: string; admin: string; denied: string };
  // the uid the admin account logs in as: the sshd's own account, which is the test process's uid
  // only for the native sshd (the compose service's account has a uid of its own)
  adminUid: number;
  // a target for the service; each call gets a server of its own, so no two tests share a connection
  target(overrides?: Partial<ServerTarget>): ServerTarget;
}

const needed = (name: string): string => {
  const value = Bun.env[name];
  if (value === undefined || value === '') {
    throw new Error(
      `${name} is not set, but SSHD_TEST_FIXTURES is: it names the compose sshd-test service (compose.test.yml, put in COMPOSE_FILE), which sets this one too`,
    );
  }
  return value;
};

// a public key made for this purpose; no private half is kept anywhere
const OTHER_HOST_KEY =
  'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIL4LT2RbGSWfaf63UmhHCPUcDnIhmEybf3DYJ5SjJ17p';

let nextServerId = 1;

const fixturesOf = (
  base: Pick<SshdFixtures, 'keys' | 'hostKey' | 'users' | 'adminUid'> & {
    address: string;
    port: number;
  },
): SshdFixtures => ({
  keys: base.keys,
  hostKey: base.hostKey,
  otherHostKey: OTHER_HOST_KEY,
  users: base.users,
  adminUid: base.adminUid,
  target: (overrides = {}) => {
    const serverId = nextServerId++;
    return {
      userId: 1,
      serverId,
      address: base.address,
      hostKeyAlias: `test-server-${serverId}`,
      port: base.port,
      sshUser: base.users.admin,
      hostKey: base.hostKey,
      adapter: 'direct',
      ...overrides,
    };
  },
});

export const loadSshdFixtures = async (): Promise<SshdFixtures> => {
  const folder = Bun.env['SSHD_TEST_FIXTURES'];
  if (folder === undefined || folder === '') {
    const sshd = await nativeSshd();
    // the native sshd runs as the user running the tests
    const testUid = process.getuid?.();
    if (testUid === undefined) throw new Error('the uid of the test process is not known here');
    return fixturesOf({
      adminUid: testUid,
      keys: sshd.keys,
      hostKey: sshd.hostKey,
      users: { observe: sshd.user, admin: sshd.user, denied: sshd.deniedUser },
      address: sshd.host,
      port: sshd.port,
    });
  }
  const read = async (name: string): Promise<string> => readFile(join(folder, name), 'utf8');
  const users = {
    observe: Bun.env['SSHD_TEST_OBSERVE_USER'] ?? 'observe',
    admin: Bun.env['SSHD_TEST_ADMIN_USER'] ?? 'admin',
    denied: Bun.env['SSHD_TEST_DENIED_USER'] ?? 'denied',
  };
  const hostKey = (await read('host_key')).trim();
  const adminUid = Number((await read('admin_uid')).trim());
  if (!Number.isInteger(adminUid)) {
    throw new Error(
      `${join(folder, 'admin_uid')} does not hold a uid: rebuild the sshd-test service`,
    );
  }
  const address = needed('SSHD_TEST_HOST');
  const port = Number(needed('SSHD_TEST_PORT'));
  return fixturesOf({
    keys: {
      observe: await read('observe_key'),
      admin: await read('admin_key'),
      stranger: await read('stranger_key'),
    },
    hostKey,
    users,
    adminUid,
    address,
    port,
  });
};
