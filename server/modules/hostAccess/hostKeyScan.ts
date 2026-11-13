import { fingerprintOf } from './keyFingerprint';
import { parseHostKey } from './serverTarget';
import { runSsh } from './sshProcess';
import { failed, succeeded } from './transport';
import type { Result } from './transport';

/*
 * Reads the host key a server presents, with the stock ssh-keyscan (argv only, a clean
 * environment, like every ssh program the hub starts: sshProcess.ts). The person decides whether to
 * trust it; this only reports it. The caller passes an address the address policy has vetted
 * (addressPolicy.ts vetAddress), the one it would connect to.
 *
 * Of the keys the server offers, ed25519 is preferred, then ECDSA, then RSA: the connector asks
 * ssh for exactly the pinned key's type (directSsh.ts), so any of them can be pinned. The fingerprint
 * is the form `ssh-keygen -l` prints.
 */

// cspell:words nistp

const SCAN_OUTPUT_BYTES = 64 * 1024;
const KEY_TYPE_PREFERENCE = ['ssh-ed25519', 'ecdsa-sha2-nistp', 'ssh-rsa'];
const SECONDS = 1_000;
// ssh-keyscan's own timeout is a second shorter than ours, so its message wins over a bare kill
const SCAN_TIMEOUT_MS = 10 * SECONDS;

export interface ScannedHostKey {
  // `<type> <base64>`, the line that is pinned
  line: string;
  keyType: string;
  fingerprint: string;
}

const preferenceOf = (keyType: string): number => {
  const rank = KEY_TYPE_PREFERENCE.findIndex((prefix) => keyType.startsWith(prefix));
  return rank === -1 ? KEY_TYPE_PREFERENCE.length : rank;
};

const firstMessage = (stderr: string): string =>
  stderr
    .split('\n')
    .map((line) => line.trim())
    // lines that start with # are ssh-keyscan's progress notes, not failures
    .find((line) => line !== '' && !line.startsWith('#')) ?? '';

/*
 * The host key `address:port` presents, or why none could be read: unreachable (nothing answered,
 * or nothing offered a key), timeout, cancelled, notConfigured (ssh-keyscan could not start). O(1)
 * process starts; output capped at 64 KiB.
 */
export const scanHostKey = async (
  address: string,
  port: number,
  signal: AbortSignal,
): Promise<Result<ScannedHostKey>> => {
  const ran = await runSsh({
    program: 'ssh-keyscan',
    argv: [
      '-T',
      String(SCAN_TIMEOUT_MS / SECONDS - 1),
      '-p',
      String(port),
      '-t',
      'ed25519,ecdsa,rsa',
      '--',
      address,
    ],
    timeoutMs: SCAN_TIMEOUT_MS,
    maxBytes: SCAN_OUTPUT_BYTES,
    signal,
  });
  if (!ran.ok) return ran;
  const keys = ran.value.stdout
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.startsWith('#'))
    .flatMap((line) => {
      // `<host> <type> <base64>`; the key part is parsed as a pinned key line would be
      const [, keyType, base64] = line.trim().split(/\s+/);
      if (keyType === undefined || base64 === undefined) return [];
      const parsed = parseHostKey(`${keyType} ${base64}`);
      return parsed.ok ? [parsed.value] : [];
    })
    .sort((a, b) => preferenceOf(a.type) - preferenceOf(b.type));
  const [best] = keys;
  if (best === undefined) {
    const message = firstMessage(ran.value.stderr);
    return failed({
      kind: 'unreachable',
      detail: message === '' ? 'the server offered no host key' : message.slice(0, 300),
    });
  }
  return succeeded({
    line: `${best.type} ${best.base64}`,
    keyType: best.type,
    fingerprint: fingerprintOf(Buffer.from(best.base64, 'base64')),
  });
};
