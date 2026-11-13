import { chmod, copyFile, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readHostSshSettings } from '../modules/hostAccess/config';
import type { PlainSshSettings } from '../modules/hostAccess/config';

/*
 * The sshd test service the host-access tests log in to (compose.yml `sshd-test`, sshd-test/), as
 * its fixtures volume shows it. SSHD_TEST_HOST, SSHD_TEST_PORT and SSHD_TEST_FIXTURES come from the
 * server service's environment; SSHD_TEST_OBSERVE_USER, SSHD_TEST_ADMIN_USER and
 * SSHD_TEST_DENIED_USER name the accounts and default to the service's own. A missing variable
 * fails the test run with its name: these tests never skip. The fixture keys are copied to 0600
 * files in a folder of the test's own, as the hub's real key files are.
 */

export interface SshdFixtures {
  settings: PlainSshSettings;
  deniedUser: string;
  // a private key sshd does not know
  strangerKeyFile: string;
  // a valid host key line that is not the service's
  otherHostKey: { type: string; base64: string };
}

const needed = (name: string): string => {
  const value = Bun.env[name];
  if (value === undefined || value === '') {
    throw new Error(`${name} is not set; the host-access tests need the compose sshd-test service`);
  }
  return value;
};

// a public key made for this purpose; no private half is kept anywhere
const OTHER_HOST_KEY = {
  type: 'ssh-ed25519',
  base64: 'AAAAC3NzaC1lZDI1NTE5AAAAIL4LT2RbGSWfaf63UmhHCPUcDnIhmEybf3DYJ5SjJ17p',
};

export const loadSshdFixtures = async (): Promise<SshdFixtures> => {
  const fixtures = needed('SSHD_TEST_FIXTURES');
  const folder = await mkdtemp(join(tmpdir(), 'sshd-keys-'));
  const keyFiles: Record<string, string> = {};
  for (const name of ['observe_key', 'admin_key', 'stranger_key']) {
    keyFiles[name] = join(folder, name);
    await copyFile(join(fixtures, name), keyFiles[name]);
    await chmod(keyFiles[name], 0o600);
  }
  const hostKey = (await readFile(join(fixtures, 'host_key'), 'utf8')).trim();
  const settings = readHostSshSettings({
    HOST_TRANSPORT: 'plainSsh',
    HOST_SSH_HOST: needed('SSHD_TEST_HOST'),
    HOST_SSH_PORT: needed('SSHD_TEST_PORT'),
    HOST_SSH_OBSERVE_USER: Bun.env['SSHD_TEST_OBSERVE_USER'] ?? 'observe',
    HOST_SSH_ADMIN_USER: Bun.env['SSHD_TEST_ADMIN_USER'] ?? 'admin',
    HOST_SSH_HOST_KEY: hostKey,
    HOST_SSH_OBSERVE_KEY_FILE: keyFiles['observe_key'],
    HOST_SSH_ADMIN_KEY_FILE: keyFiles['admin_key'],
  });
  if (!settings.ok) throw new Error(`sshd fixtures: ${JSON.stringify(settings.error)}`);
  return {
    settings: settings.value,
    deniedUser: Bun.env['SSHD_TEST_DENIED_USER'] ?? 'denied',
    strangerKeyFile: keyFiles['stranger_key'] ?? '',
    otherHostKey: OTHER_HOST_KEY,
  };
};
