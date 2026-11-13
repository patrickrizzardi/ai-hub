import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ServerTarget } from '../modules/hostAccess/transport';

/*
 * The sshd test service the server-access tests log in to (compose.test.yml `sshd-test`, sshd-test/), as
 * its fixtures volume shows it. SSHD_TEST_HOST, SSHD_TEST_PORT and SSHD_TEST_FIXTURES come from the
 * server service's environment; SSHD_TEST_OBSERVE_USER, SSHD_TEST_ADMIN_USER and
 * SSHD_TEST_DENIED_USER name the accounts and default to the service's own. A missing variable
 * fails the test run with its name: these tests never skip.
 */

export interface SshdFixtures {
  // private keys, as the secrets store would hand them over
  keys: { observe: string; admin: string; stranger: string };
  // the service's host key as a pinned `<type> <base64>` line
  hostKey: string;
  // a valid host key line that is not the service's
  otherHostKey: string;
  users: { observe: string; admin: string; denied: string };
  // a target for the service; each call gets a server of its own, so no two tests share a connection
  target(overrides?: Partial<ServerTarget>): ServerTarget;
}

const needed = (name: string): string => {
  const value = Bun.env[name];
  if (value === undefined || value === '') {
    throw new Error(
      `${name} is not set; the server-access tests need the compose sshd-test service (compose.test.yml, put in COMPOSE_FILE)`,
    );
  }
  return value;
};

// a public key made for this purpose; no private half is kept anywhere
const OTHER_HOST_KEY =
  'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIL4LT2RbGSWfaf63UmhHCPUcDnIhmEybf3DYJ5SjJ17p';

let nextServerId = 1;

export const loadSshdFixtures = async (): Promise<SshdFixtures> => {
  const folder = needed('SSHD_TEST_FIXTURES');
  const read = async (name: string): Promise<string> => readFile(join(folder, name), 'utf8');
  const users = {
    observe: Bun.env['SSHD_TEST_OBSERVE_USER'] ?? 'observe',
    admin: Bun.env['SSHD_TEST_ADMIN_USER'] ?? 'admin',
    denied: Bun.env['SSHD_TEST_DENIED_USER'] ?? 'denied',
  };
  const hostKey = (await read('host_key')).trim();
  const address = needed('SSHD_TEST_HOST');
  const port = Number(needed('SSHD_TEST_PORT'));
  return {
    keys: {
      observe: await read('observe_key'),
      admin: await read('admin_key'),
      stranger: await read('stranger_key'),
    },
    hostKey,
    otherHostKey: OTHER_HOST_KEY,
    users,
    target: (overrides = {}) => {
      const serverId = nextServerId++;
      return {
        userId: 1,
        serverId,
        address,
        hostKeyAlias: `test-server-${serverId}`,
        port,
        sshUser: users.admin,
        hostKey,
        adapter: 'direct',
        ...overrides,
      };
    },
  };
};
