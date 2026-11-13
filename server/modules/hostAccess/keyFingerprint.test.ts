import { describe, expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { readPrivateKey } from './keyFingerprint';

/*
 * The key reader (keyFingerprint.ts), High tier (untrusted input that becomes a secret). Bugs
 * caught: a fingerprint that is not the one `ssh-keygen -l` prints (the user could not match it to
 * their key); a passphrase-protected, public, unsupported or damaged key accepted and stored, to
 * fail only when an agent first runs a command; the wrong failure named; and the key text echoed in
 * an error.
 */

const sshString = (bytes: Buffer): Buffer => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
};
const sshText = (text: string): Buffer => sshString(Buffer.from(text, 'latin1'));

// An OpenSSH key file around a public blob: the private section holds only the equal check
// integers, which is all the reader looks at.
const openSshFile = (publicBlob: Buffer, cipher = 'none'): string => {
  const checkIntegers = Buffer.from([1, 2, 3, 4, 1, 2, 3, 4]);
  const body = Buffer.concat([
    Buffer.from('openssh-key-v1\0', 'latin1'),
    sshText(cipher),
    sshText(cipher === 'none' ? 'none' : 'bcrypt'),
    sshString(Buffer.alloc(0)),
    Buffer.from([0, 0, 0, 1]),
    sshString(publicBlob),
    sshString(checkIntegers),
  ]);
  return `-----BEGIN OPENSSH PRIVATE KEY-----\n${body.toString('base64').replace(/(.{70})/g, '$1\n')}\n-----END OPENSSH PRIVATE KEY-----\n`;
};

// github.com's published ed25519 host key and the fingerprint GitHub documents for it
const GITHUB_BLOB = Buffer.from(
  'AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl',
  'base64',
);
const GITHUB_FINGERPRINT = 'SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU';

const pem = (type: 'ed25519' | 'rsa' | 'ec', options: object = {}, format = 'pkcs8'): string =>
  (
    generateKeyPairSync(type as never, options as never) as { privateKey: KeyObject }
  ).privateKey.export({
    type: format as 'pkcs8',
    format: 'pem',
  }) as string;

const failureOf = (text: string): { code: string; message: string } => {
  try {
    readPrivateKey(text);
  } catch (error) {
    const { code, message } = error as { code: string; message: string };
    return { code, message };
  }
  throw new Error('the key was accepted');
};

describe('the fingerprint', () => {
  test("is SHA-256 of the public blob, as `ssh-keygen -l` prints it (GitHub's published key)", () => {
    expect(readPrivateKey(openSshFile(GITHUB_BLOB)).fingerprint).toBe(GITHUB_FINGERPRINT);
  });

  test.each([
    ['ed25519', 'ed25519', {}, 'pkcs8'],
    ['rsa 2048 (pkcs8)', 'rsa', { modulusLength: 2048 }, 'pkcs8'],
    ['rsa 2048 (pkcs1)', 'rsa', { modulusLength: 2048 }, 'pkcs1'],
    ['ecdsa p-256 (sec1)', 'ec', { namedCurve: 'prime256v1' }, 'sec1'],
    ['ecdsa p-384', 'ec', { namedCurve: 'secp384r1' }, 'pkcs8'],
    ['ecdsa p-521', 'ec', { namedCurve: 'secp521r1' }, 'pkcs8'],
  ] as const)(
    'of a %s PEM key has the form ssh-keygen prints, and is stable',
    (_, type, options, format) => {
      const text = pem(type, options, format);
      const read = readPrivateKey(text);
      expect(read.fingerprint).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
      expect(readPrivateKey(text).fingerprint).toBe(read.fingerprint);
      expect(readPrivateKey(pem(type, options, format)).fingerprint).not.toBe(read.fingerprint);
    },
  );

  test('of a PEM ed25519 key is the one its wire blob hashes to', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const raw = Buffer.from(publicKey.export({ format: 'jwk' }).x ?? '', 'base64url');
    const blob = Buffer.concat([sshText('ssh-ed25519'), sshString(raw)]);
    const expected = readPrivateKey(openSshFile(blob)).fingerprint;
    expect(readPrivateKey(privateKey.export({ type: 'pkcs8', format: 'pem' }) as string)).toEqual({
      fingerprint: expected,
      normalized: expect.any(String),
    });
  });

  test('is read with CRLF line ends, and the stored text ends in one line feed', () => {
    const text = pem('ed25519');
    const read = readPrivateKey(`  ${text.replaceAll('\n', '\r\n')}\r\n\r\n`);
    expect(read.normalized).toBe(text);
    expect(read.fingerprint).toBe(readPrivateKey(text).fingerprint);
  });
});

// declared before the describe below, which reads them while the file loads
const DSA_PKCS8 = `-----BEGIN PRIVATE KEY-----
MIIBXAIBADCCATQGByqGSM44BAEwggEnAoGBAMhqIOm6I0+1+sM5lGRiqTiIxcMw
BJHemp5G2mXWWYK9XZmyM6RcyOLGlgnuUzB+A9l/tJHApmxUHvsdy27tcf5W/bFj
pqM2ng2lGC28AgNYPRbNBjNMHljJ95bcW4KiDL7j6NunWjVsUWzrXA0HFhYFvprd
EMYx51koHLqL+ZYVAh0A6aMY3ld6EElcZKBM782GzBv1w0d1FW/I9siVrwKBgQC/
8wrcqAoLnRPQebsTU2oquxaeaFixnK+osQss0USJEsOKqMARbJjwHniSWugVj+pI
C5sKJBcMl9+HBHxFYU7G0SKvgrKvwoI+dMefxTfdoF0KFDWVt78Fjc8xI7x5eITv
GUpH/JRG7bwvHUbHymW4H/2Bx0EnRcU4iKoT+liSnwQfAh0A5E2OIWf7o0xUMkPK
XSRBgDoMRARCHs34yaT94A==
-----END PRIVATE KEY-----`;

const ED448_PKCS8 = `-----BEGIN PRIVATE KEY-----
MEcCAQAwBQYDK2VxBDsEOYH1IUG8NwBM8Z1lOQt6pbnYgcOEscxahxy8CQmONzpD
fvvwvTZZoOZSWvDFB+X0kFenM3BX9GCqPg==
-----END PRIVATE KEY-----`;

describe('a key that is refused', () => {
  const ed25519 = pem('ed25519');
  test.each([
    ['empty-looking text', 'not a key', 'keyUnreadable'],
    ['a public key line', 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMq user@host', 'keyUnreadable'],
    [
      'a public PEM',
      '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAAAAA\n-----END PUBLIC KEY-----',
      'keyUnreadable',
    ],
    ['a truncated PEM', ed25519.slice(0, ed25519.length - 40), 'keyUnreadable'],
    [
      'a damaged PEM body',
      '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----',
      'keyUnreadable',
    ],
    [
      'a mismatched END line',
      ed25519.replace('END PRIVATE KEY', 'END RSA PRIVATE KEY'),
      'keyUnreadable',
    ],
    [
      'a damaged OpenSSH body',
      '-----BEGIN OPENSSH PRIVATE KEY-----\nAAAAAAAA\n-----END OPENSSH PRIVATE KEY-----',
      'keyUnreadable',
    ],
    [
      'an OpenSSH key with unequal check integers',
      openSshFile(GITHUB_BLOB).replace(/.{4}\n-----END/, 'AAAA\n-----END'),
      'keyUnreadable',
    ],
    [
      'an encrypted PKCS#8 key',
      '-----BEGIN ENCRYPTED PRIVATE KEY-----\nAAAA\n-----END ENCRYPTED PRIVATE KEY-----',
      'keyEncrypted',
    ],
    [
      'an encrypted PKCS#1 key',
      '-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,00\n\nAAAA\n-----END RSA PRIVATE KEY-----',
      'keyEncrypted',
    ],
    ['an encrypted OpenSSH key', openSshFile(GITHUB_BLOB, 'aes256-ctr'), 'keyEncrypted'],
    [
      'a DSA key',
      '-----BEGIN DSA PRIVATE KEY-----\nAAAA\n-----END DSA PRIVATE KEY-----',
      'keyTypeUnsupported',
    ],
    [
      'an OpenSSH sk- key',
      openSshFile(sshText('sk-ssh-ed25519@openssh.com')),
      'keyTypeUnsupported',
    ],
    ['an X25519 key', x25519(), 'keyTypeUnsupported'],
    // a curve JWK cannot name: its export threw a plain error, a 500 rather than this 400
    ['an EC key on secp224r1', pem('ec', { namedCurve: 'secp224r1' }), 'keyTypeUnsupported'],
    // fixed fixtures: Bun cannot generate either (made with `openssl genpkey`)
    ['a PKCS#8 DSA key', DSA_PKCS8, 'keyTypeUnsupported'],
    ['a PKCS#8 Ed448 key', ED448_PKCS8, 'keyTypeUnsupported'],
  ] as const)('%s is %s', (_, text, code) => {
    const failure = failureOf(text);
    expect(failure.code).toBe(code);
    // fixed text: nothing of the input comes back
    expect(failure.message).not.toContain('AAAA');
  });
});

function x25519(): string {
  return generateKeyPairSync('x25519').privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  }) as string;
}
