import { describe, expect, test } from 'bun:test';
import { keyringFrom, open, parseKey, seal, SecretOpenError } from './crypto';
import type { Binding, Keyring, Sealed } from './crypto';

/*
 * Sealing and opening (crypto.ts), with no database: High tier (secrets). Each test names the bug
 * it catches.
 */

const rawKey = (): string =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');

const keyring = keyringFrom(rawKey());
const binding: Binding = { userId: 7, kind: 'project', id: 42 };

const flipByte = (buffer: Buffer, index: number): Buffer => {
  const copy = Buffer.from(buffer);
  copy[index] = (copy[index] ?? 0) ^ 0xff;
  return copy;
};

describe('reading SECRETS_ENCRYPTION_KEY', () => {
  const valid = rawKey();
  test.each([
    ['unset', undefined, 'is not set'],
    ['empty', '', 'is not set'],
    ['42 characters', valid.slice(0, 42), 'is malformed'],
    ['44 characters', `${valid}A`, 'is malformed'],
    ['standard base64 with padding', `${valid.slice(0, 42)}+=`, 'is malformed'],
    ['a slash', `${valid.slice(0, 42)}/`, 'is malformed'],
    ['33 bytes', Buffer.alloc(33, 1).toString('base64url'), 'is malformed'],
    // 32 zero bytes are 42 A's and a final A; a final B sets a spare bit and decodes the same
    ['a non-canonical last character', `${'A'.repeat(42)}B`, 'is malformed'],
  ])(
    "High: %s is refused (bug: a key of the wrong size or alphabet accepted (a short key, standard base64 with padding, a 33-byte key, a non-canonical last character that decodes to the same bytes as another string), or the key's text echoed into the message that goes to the log)",
    (_name, raw, why) => {
      let message = '';
      try {
        parseKey(raw);
      } catch (error) {
        message = error instanceof Error ? error.message : '';
      }
      expect(message).toContain(`SECRETS_ENCRYPTION_KEY ${why}`);
      if (raw !== undefined && raw !== '') expect(message).not.toContain(raw);
    },
  );

  test('High: a well-formed key is read as its 32 bytes (bug: a key accepted but read as other bytes than it encodes (its text as UTF-8, or standard base64), so a rotation tool or a restore that decodes it properly opens nothing)', () => {
    expect(parseKey(valid)).toEqual(Buffer.from(valid, 'base64url'));
    expect(parseKey(valid)).toHaveLength(32);
  });
});

describe('seal and open', () => {
  test.each([
    ['one line', 'sk_test_51Hq8example'],
    [
      'an SSH key with its line breaks',
      '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjE\r\nAAAA\n-----END OPENSSH PRIVATE KEY-----\n',
    ],
    ['unicode', 'pässwörd 🔑 秘密'],
    ['surrounding spaces', '  padded  '],
    ['the size cap', 'x'.repeat(32_768)],
  ])(
    'High: %s round-trips exactly (bug: a value changed on the way through: line breaks of an SSH key or a PEM certificate normalized, a multi-byte character split, trailing spaces trimmed, a long value cut short)',
    (_name, value) => {
      expect(open(keyring, seal(keyring, value, binding), binding)).toBe(value);
    },
  );

  test('High: every seal takes a fresh 12-byte nonce (bug: a nonce reused between seals (two ciphertexts of one value would match, and GCM with a repeated nonce leaks the key stream), or a nonce of the wrong size)', () => {
    const first = seal(keyring, 'same', binding);
    const second = seal(keyring, 'same', binding);
    expect(first.nonce).toHaveLength(12);
    expect(first.nonce.equals(second.nonce)).toBe(false);
    expect(first.ciphertext.equals(second.ciphertext)).toBe(false);
    expect(first.keyVersion).toBe(1);
  });

  const sealed = seal(keyring, 'the value', binding);
  const tagStart = sealed.ciphertext.length - 16;
  const otherKeyring: Keyring = keyringFrom(rawKey());
  test.each<[string, Keyring, Sealed, Binding]>([
    ['a wrong key', otherKeyring, sealed, binding],
    [
      'a changed ciphertext byte',
      keyring,
      { ...sealed, ciphertext: flipByte(sealed.ciphertext, 0) },
      binding,
    ],
    [
      'a changed tag byte',
      keyring,
      { ...sealed, ciphertext: flipByte(sealed.ciphertext, tagStart) },
      binding,
    ],
    ['a changed nonce', keyring, { ...sealed, nonce: flipByte(sealed.nonce, 0) }, binding],
    [
      'a cut-off tag',
      keyring,
      { ...sealed, ciphertext: sealed.ciphertext.subarray(0, 10) },
      binding,
    ],
    ['another user', keyring, sealed, { ...binding, userId: 8 }],
    ['another kind', keyring, sealed, { ...binding, kind: 'git' }],
    ['another row', keyring, sealed, { ...binding, id: 43 }],
    ['an unknown key version', keyring, { ...sealed, keyVersion: 2 }, binding],
  ])(
    "High: %s does not open (bug: anything but the right key, the untouched ciphertext and its own row opening a value: a wrong key; a changed byte of the ciphertext, the tag or the nonce; a ciphertext moved to another user's row, to another kind, or to another id; a key version the hub does not hold. Each must fail with SecretOpenError, which says nothing about the value)",
    (_name, ring, input, at) => {
      let caught: unknown = null;
      try {
        open(ring, input, at);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(SecretOpenError);
      expect((caught as Error).message).not.toContain('the value');
    },
  );

  test('High: a keyring with two versions opens both and seals with the current one (bug: a rotation that cannot read rows sealed with the old key, or that keeps sealing with it: the keyring opens each row with the version it records and seals with the current one)', () => {
    const oldRow = seal(keyring, 'old', binding);
    const newKey = keyringFrom(rawKey()).keys.get(1) ?? Buffer.alloc(0);
    const rotated: Keyring = {
      current: 2,
      keys: new Map([
        [1, keyring.keys.get(1) ?? Buffer.alloc(0)],
        [2, newKey],
      ]),
    };
    const newRow = seal(rotated, 'new', binding);
    expect([
      newRow.keyVersion,
      open(rotated, oldRow, binding),
      open(rotated, newRow, binding),
    ]).toEqual([2, 'old', 'new']);
  });
});
