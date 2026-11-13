import { chmod, mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, test } from 'bun:test';
import { checkKeyFile, readHostSshSettings } from './config';

/*
 * High tier (the deployment config that gates every host connection, and the check that a private
 * key file is not readable by others). Bug caught: host access running with a half-set config
 * (a default standing in for a missing variable), an option-looking host or user reaching ssh's
 * argv, and a group- or world-readable key being used.
 */

const GOOD = {
  HOST_TRANSPORT: 'plainSsh',
  HOST_SSH_HOST: 'host.example',
  HOST_SSH_PORT: '2222',
  HOST_SSH_OBSERVE_USER: 'observe',
  HOST_SSH_ADMIN_USER: 'admin',
  HOST_SSH_HOST_KEY:
    'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIL4LT2RbGSWfaf63UmhHCPUcDnIhmEybf3DYJ5SjJ17p',
  HOST_SSH_OBSERVE_KEY_FILE: '/keys/observe',
  HOST_SSH_ADMIN_KEY_FILE: '/keys/admin',
};

describe('readHostSshSettings', () => {
  test('reads the named settings', () => {
    expect(readHostSshSettings(GOOD)).toEqual({
      ok: true,
      value: {
        host: 'host.example',
        port: 2222,
        users: { observe: 'observe', admin: 'admin' },
        hostKey: { type: 'ssh-ed25519', base64: GOOD.HOST_SSH_HOST_KEY.split(' ')[1] },
        keyFiles: { observe: '/keys/observe', admin: '/keys/admin' },
      },
    });
  });

  test('reads the environment it is given on every call', () => {
    const first = readHostSshSettings(GOOD);
    const second = readHostSshSettings({ ...GOOD, HOST_SSH_PORT: '22' });
    expect(first.ok && first.value.port).toBe(2222);
    expect(second.ok && second.value.port).toBe(22);
  });

  test.each<[string, Record<string, string | undefined>]>([
    ['HOST_TRANSPORT unset', { ...GOOD, HOST_TRANSPORT: undefined }],
    ['HOST_TRANSPORT empty', { ...GOOD, HOST_TRANSPORT: '' }],
    ['an unknown transport', { ...GOOD, HOST_TRANSPORT: 'tailscale' }],
    ['no host', { ...GOOD, HOST_SSH_HOST: undefined }],
    ['a blank user', { ...GOOD, HOST_SSH_ADMIN_USER: '  ' }],
    ['no key file', { ...GOOD, HOST_SSH_ADMIN_KEY_FILE: undefined }],
    ['port 0', { ...GOOD, HOST_SSH_PORT: '0' }],
    ['port 65536', { ...GOOD, HOST_SSH_PORT: '65536' }],
    ['a port with text', { ...GOOD, HOST_SSH_PORT: '22x' }],
    ['a host that is an ssh option', { ...GOOD, HOST_SSH_HOST: '-oProxyCommand=id' }],
    ['a host with a space', { ...GOOD, HOST_SSH_HOST: 'a b' }],
    ['a user that is an ssh option', { ...GOOD, HOST_SSH_OBSERVE_USER: '-oX=y' }],
    ['a host key with one field', { ...GOOD, HOST_SSH_HOST_KEY: 'ssh-ed25519' }],
    ['a host key of the wrong type', { ...GOOD, HOST_SSH_HOST_KEY: 'rm AAAA' }],
    ['a host key that is not base64', { ...GOOD, HOST_SSH_HOST_KEY: 'ssh-ed25519 AA;' }],
  ])('%s is notConfigured', (_name, env) => {
    const result = readHostSshSettings(env);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error.kind).toBe('notConfigured');
  });

  test('the error names the missing variable', () => {
    const result = readHostSshSettings({ ...GOOD, HOST_SSH_PORT: undefined });
    expect(!result.ok && result.error.kind === 'notConfigured' && result.error.detail).toContain(
      'HOST_SSH_PORT',
    );
  });
});

describe('checkKeyFile', () => {
  let folder = '';
  const fileWithMode = async (name: string, mode: number): Promise<string> => {
    const path = join(folder, name);
    await writeFile(path, 'key');
    await chmod(path, mode);
    return path;
  };
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'key-check-'));
  });

  test.each([0o600, 0o400])('mode %o is used', async (mode) => {
    const path = await fileWithMode(`ok-${mode}`, mode);
    expect(await checkKeyFile('admin', path)).toEqual({ ok: true, value: path });
  });

  test.each([0o640, 0o604, 0o644, 0o660, 0o666, 0o700 + 0o007])(
    'mode %o is refused, never used',
    async (mode) => {
      const result = await checkKeyFile('observe', await fileWithMode(`loose-${mode}`, mode));
      expect(!result.ok && result.error.kind).toBe('refused');
      expect(!result.ok && result.error.kind === 'refused' && result.error.detail).toContain(
        'HOST_SSH_OBSERVE_KEY_FILE',
      );
    },
  );

  test('a missing file and a folder are notConfigured', async () => {
    await mkdir(join(folder, 'dir'));
    for (const path of [join(folder, 'absent'), join(folder, 'dir')]) {
      const result = await checkKeyFile('admin', path);
      expect(!result.ok && result.error.kind).toBe('notConfigured');
    }
  });
});
