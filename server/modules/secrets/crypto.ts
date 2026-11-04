import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { SecretKind } from '../../../shared/validation/Secret';

/*
 * Sealing and opening secret values: AES-256-GCM with a fresh random 96-bit nonce for every seal
 * and the 16-byte tag stored after the ciphertext. The additional authenticated data is the row's
 * owner, kind and id, so a ciphertext copied onto another row, or another user's, fails to open.
 *
 * Keys come from SECRETS_ENCRYPTION_KEY: 32 random bytes as base64url without padding (43
 * characters), the shape `openssl rand -base64 32 | tr '+/' '-_' | tr -d =` prints. It is read once
 * (activeKeyring), and main.ts reads it before the hub answers anything, so a missing or malformed
 * key stops the hub starting. No message here ever includes the key.
 *
 * Every row records the version of the key that sealed it. Today there is one key, version 1; a
 * rotation adds the next version to the keyring, seals with it, and re-seals the old rows, without
 * changing the shape of anything here. A row whose version the keyring does not hold fails to open.
 *
 * Only the store (store.ts) calls open: it is the one way a plaintext leaves the secrets module.
 */

export const KEY_ENV = 'SECRETS_ENCRYPTION_KEY';
const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const BASE64URL_KEY = /^[A-Za-z0-9_-]{43}$/;

export interface Keyring {
  // the version new seals use
  current: number;
  keys: ReadonlyMap<number, Buffer>;
}

// What a ciphertext is bound to: the row it is stored on.
export interface Binding {
  userId: number;
  kind: SecretKind;
  id: number;
}

export interface Sealed {
  ciphertext: Buffer;
  nonce: Buffer;
  keyVersion: number;
}

// A sealed value that would not open: a wrong or missing key, a changed ciphertext, nonce or tag,
// or a ciphertext moved to another row. It says which row and nothing else.
export class SecretOpenError extends Error {}

// Reads one key. Throws naming the variable, never echoing what it holds.
export const parseKey = (raw: string | undefined): Buffer => {
  const shape = `${KEY_ENV} must be ${KEY_BYTES} random bytes as base64url without padding (43 characters); make one with: openssl rand -base64 ${KEY_BYTES} | tr '+/' '-_' | tr -d =`;
  if (raw === undefined || raw === '') throw new Error(`${KEY_ENV} is not set. ${shape}`);
  if (!BASE64URL_KEY.test(raw)) throw new Error(`${KEY_ENV} is malformed. ${shape}`);
  const key = Buffer.from(raw, 'base64url');
  // 43 characters carry 258 bits; a key whose last character sets the 2 spare ones is not canonical
  if (key.length !== KEY_BYTES || key.toString('base64url') !== raw) {
    throw new Error(`${KEY_ENV} is malformed. ${shape}`);
  }
  return key;
};

export const keyringFrom = (raw: string | undefined): Keyring => ({
  current: 1,
  keys: new Map([[1, parseKey(raw)]]),
});

let active: Keyring | null = null;

// The hub's keyring, read from the environment the first time it is asked for.
export const activeKeyring = (): Keyring => {
  active ??= keyringFrom(Bun.env[KEY_ENV]);
  return active;
};

const aadOf = ({ userId, kind, id }: Binding): Buffer =>
  Buffer.from(`ai-hub/secret/v1\0${userId}\0${kind}\0${id}`, 'utf8');

const keyOf = (keyring: Keyring, version: number, binding: Binding): Buffer => {
  const key = keyring.keys.get(version);
  if (key === undefined) {
    throw new SecretOpenError(
      `Secret ${binding.id} was sealed with key version ${version}, which this hub does not hold`,
    );
  }
  return key;
};

export const seal = (keyring: Keyring, plaintext: string, binding: Binding): Sealed => {
  const key = keyOf(keyring, keyring.current, binding);
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(aadOf(binding));
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return { ciphertext, nonce, keyVersion: keyring.current };
};

export const open = (keyring: Keyring, sealed: Sealed, binding: Binding): string => {
  const key = keyOf(keyring, sealed.keyVersion, binding);
  if (sealed.nonce.length !== NONCE_BYTES || sealed.ciphertext.length < TAG_BYTES) {
    throw new SecretOpenError(`Secret ${binding.id} could not be opened`);
  }
  const body = sealed.ciphertext.subarray(0, sealed.ciphertext.length - TAG_BYTES);
  const tag = sealed.ciphertext.subarray(sealed.ciphertext.length - TAG_BYTES);
  try {
    const decipher = createDecipheriv(ALGORITHM, key, sealed.nonce, { authTagLength: TAG_BYTES });
    decipher.setAAD(aadOf(binding));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
  } catch {
    throw new SecretOpenError(`Secret ${binding.id} could not be opened`);
  }
};
