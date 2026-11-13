// cspell:words nistp mpint OSSL secp
import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import type { KeyObject, webcrypto } from 'node:crypto';
import { ServersError } from './serversErrors';

/*
 * Reads a pasted SSH private key far enough to say what it is and to give its public fingerprint,
 * the one thing about a stored key any answer shows. Never opens a connection and never keeps or
 * logs the text; every error here is fixed text, since the input is the secret.
 *
 * Accepted: an unencrypted OpenSSH key (`BEGIN OPENSSH PRIVATE KEY`), or PKCS#8, PKCS#1 or SEC1 PEM,
 * of type ed25519, RSA, or ECDSA on P-256, P-384 or P-521. A key protected by a passphrase is
 * refused (keyEncrypted): ssh cannot use it unattended and the hub holds no passphrase.
 *
 * The fingerprint is `SHA256:` and the unpadded base64 of the SHA-256 of the public key's SSH wire
 * blob (RFC 4253 section 6.6), what `ssh-keygen -l` prints. The blob of an OpenSSH key is stored in
 * the file; that of a PEM key is built from its public half (RFC 4253, RFC 5656, RFC 8709).
 */

export interface ReadKey {
  // the text to store: line ends as \n and exactly one at the end, which OpenSSH requires
  normalized: string;
  fingerprint: string;
}

const unreadable = (): ServersError =>
  new ServersError(
    'That is not a private key the hub can read. Paste the whole file, including the BEGIN and END lines.',
    'invalid',
    'keyUnreadable',
  );

const encrypted = (): ServersError =>
  new ServersError(
    'That key is protected by a passphrase. Use a key without one: ssh cannot ask for it when an agent runs a command.',
    'invalid',
    'keyEncrypted',
  );

const unsupported = (): ServersError =>
  new ServersError(
    'That key type is not supported. Use ed25519, RSA, or ECDSA on P-256, P-384 or P-521.',
    'invalid',
    'keyTypeUnsupported',
  );

const OPENSSH_MAGIC = Buffer.from('openssh-key-v1\0', 'latin1');
const SSH_KEY_TYPES = new Set([
  'ssh-ed25519',
  'ssh-rsa',
  'ecdsa-sha2-nistp256',
  'ecdsa-sha2-nistp384',
  'ecdsa-sha2-nistp521',
]);
const CURVES: Readonly<Record<string, { name: string; bytes: number }>> = {
  'P-256': { name: 'nistp256', bytes: 32 },
  'P-384': { name: 'nistp384', bytes: 48 },
  'P-521': { name: 'nistp521', bytes: 66 },
};

// SSH wire encodings (RFC 4251 section 5)
const uint32 = (value: number): Buffer => {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(value);
  return out;
};
const sshString = (bytes: Buffer): Buffer => Buffer.concat([uint32(bytes.length), bytes]);
const sshText = (text: string): Buffer => sshString(Buffer.from(text, 'latin1'));
const mpint = (unsigned: Buffer): Buffer => {
  let start = 0;
  while (start < unsigned.length - 1 && unsigned[start] === 0) start += 1;
  const trimmed = unsigned.subarray(start);
  const needsSign = (trimmed[0] ?? 0) >= 0x80;
  return sshString(needsSign ? Buffer.concat([Buffer.from([0]), trimmed]) : trimmed);
};

const leftPadded = (bytes: Buffer, width: number): Buffer =>
  bytes.length >= width ? bytes : Buffer.concat([Buffer.alloc(width - bytes.length), bytes]);

// The fingerprint ssh prints for a public key blob (a private key's, or a server's host key).
export const fingerprintOf = (publicBlob: Buffer): string =>
  `SHA256:${createHash('sha256').update(publicBlob).digest('base64').replace(/=+$/, '')}`;

// A cursor over an OpenSSH key's fields; a read past the end is an unreadable key.
class Reader {
  private offset = 0;

  constructor(private readonly bytes: Buffer) {}

  uint32(): number {
    if (this.offset + 4 > this.bytes.length) throw unreadable();
    const value = this.bytes.readUInt32BE(this.offset);
    this.offset += 4;
    return value;
  }

  string(): Buffer {
    const length = this.uint32();
    if (this.offset + length > this.bytes.length) throw unreadable();
    const value = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return value;
  }
}

// O(n) time and memory in the key's length.
const fromOpenSsh = (body: string): string => {
  const bytes = Buffer.from(body.replaceAll(/\s+/g, ''), 'base64');
  if (!bytes.subarray(0, OPENSSH_MAGIC.length).equals(OPENSSH_MAGIC)) throw unreadable();
  const reader = new Reader(bytes.subarray(OPENSSH_MAGIC.length));
  const cipher = reader.string().toString('latin1');
  reader.string(); // the key derivation function's name
  reader.string(); // its options
  if (cipher !== 'none') throw encrypted();
  if (reader.uint32() !== 1) throw unreadable();
  const publicBlob = reader.string();
  const privateSection = new Reader(reader.string());
  // the two check integers of an unencrypted key are equal; a damaged key's are not
  const firstCheck = privateSection.uint32();
  if (firstCheck !== privateSection.uint32()) throw unreadable();
  const keyType = new Reader(publicBlob).string().toString('latin1');
  if (!SSH_KEY_TYPES.has(keyType)) throw unsupported();
  return fingerprintOf(publicBlob);
};

// An EC key on a curve JWK has no name for (secp224r1, brainpool) is well formed but not ours.
const publicJwkOf = (key: KeyObject): webcrypto.JsonWebKey => {
  try {
    return createPublicKey(key).export({ format: 'jwk' });
  } catch (error) {
    if ((error as { code?: string }).code === 'ERR_CRYPTO_JWK_UNSUPPORTED_CURVE') {
      throw unsupported();
    }
    throw error;
  }
};

const publicBlobOf = (key: KeyObject): Buffer => {
  // the type first: exporting a DSA key as a JWK throws, which would answer 500 rather than 400
  const type = key.asymmetricKeyType;
  if (type !== 'ed25519' && type !== 'rsa' && type !== 'ec') throw unsupported();
  const jwk = publicJwkOf(key);
  const part = (field: string | undefined): Buffer => {
    if (field === undefined) throw unreadable();
    return Buffer.from(field, 'base64url');
  };
  if (type === 'ed25519') {
    return Buffer.concat([sshText('ssh-ed25519'), sshString(part(jwk.x))]);
  }
  if (type === 'rsa') {
    return Buffer.concat([sshText('ssh-rsa'), mpint(part(jwk.e)), mpint(part(jwk.n))]);
  }
  const curve = CURVES[jwk.crv ?? ''];
  if (curve === undefined) throw unsupported();
  // the uncompressed point: 0x04, then x and y, each as wide as the curve's field
  const point = Buffer.concat([
    Buffer.from([4]),
    leftPadded(part(jwk.x), curve.bytes),
    leftPadded(part(jwk.y), curve.bytes),
  ]);
  return Buffer.concat([
    sshText(`ecdsa-sha2-${curve.name}`),
    sshText(curve.name),
    sshString(point),
  ]);
};

const parsePem = (text: string): KeyObject => {
  try {
    return createPrivateKey(text);
  } catch (error) {
    // Bun cannot load a key of an algorithm it lacks (Ed448): well formed, but not one we accept
    if ((error as { code?: string }).code === 'ERR_OSSL_EVP_UNSUPPORTED_ALGORITHM') {
      throw unsupported();
    }
    throw unreadable();
  }
};

const fromPem = (text: string): string => fingerprintOf(publicBlobOf(parsePem(text)));

const BEGIN = /^-----BEGIN ([A-Z0-9 ]+)-----$/m;

export const readPrivateKey = (raw: string): ReadKey => {
  const normalized = `${raw.replaceAll('\r\n', '\n').replaceAll('\r', '\n').trim()}\n`;
  const begin = BEGIN.exec(normalized);
  if (begin === null || !normalized.trimEnd().endsWith(`-----END ${begin[1] ?? ''}-----`)) {
    throw unreadable();
  }
  const label = begin[1] ?? '';
  if (label === 'ENCRYPTED PRIVATE KEY' || /^Proc-Type:.*ENCRYPTED/m.test(normalized)) {
    throw encrypted();
  }
  if (label === 'OPENSSH PRIVATE KEY') {
    const body = normalized.slice(normalized.indexOf('\n') + 1, normalized.lastIndexOf('-----END'));
    return { normalized, fingerprint: fromOpenSsh(body) };
  }
  if (!['PRIVATE KEY', 'RSA PRIVATE KEY', 'EC PRIVATE KEY'].includes(label)) {
    throw label.endsWith('PRIVATE KEY') ? unsupported() : unreadable();
  }
  return { normalized, fingerprint: fromPem(normalized) };
};
