import { describe, expect, test } from 'bun:test';
import { BackupCryptoError, decryptChunks, encryptChunks } from './crypto';

/*
 * The backup file's encryption (crypto.ts), with no database: High tier (encryption of the whole
 * hub's data; a format a restore depends on years later). Each test names the bug it catches. A
 * chunk of 8 bytes makes every boundary case small.
 */

const CHUNK = 8;
const rawKey = Buffer.alloc(32, 7);
const otherKey = Buffer.alloc(32, 9);
const keyOfVersion = (version: number): Buffer | undefined => (version === 1 ? rawKey : undefined);

const pieces = (...parts: Uint8Array[]): AsyncIterable<Uint8Array> =>
  (async function* generate() {
    for (const part of parts) yield part;
  })();

const collect = async (stream: AsyncIterable<Uint8Array>): Promise<Buffer> => {
  const parts: Buffer[] = [];
  for await (const part of stream) parts.push(Buffer.from(part));
  return Buffer.concat(parts);
};

const seal = async (plain: Uint8Array, splitAt = plain.length || 1): Promise<Buffer> => {
  const parts: Uint8Array[] = [];
  for (let at = 0; at < plain.length; at += splitAt) parts.push(plain.subarray(at, at + splitAt));
  return collect(encryptChunks(pieces(...parts), { rawKey, keyVersion: 1, chunkBytes: CHUNK }));
};

const open = (sealed: Uint8Array, keys = keyOfVersion): Promise<Buffer> =>
  collect(decryptChunks(pieces(sealed), { keyOfVersion: keys }));

const text = (length: number): Buffer =>
  Buffer.from(Array.from({ length }, (_, i) => (i * 7 + 1) % 251));

describe('sealing and opening a backup', () => {
  // Bug caught: a chunk-boundary off-by-one that loses, repeats or mis-sizes the last chunk: empty
  // input, one byte, one short of a chunk, exactly a chunk, one over, a whole number of chunks and
  // one over that, each fed whole and in 3-byte pieces that straddle chunks.
  test.each([0, 1, CHUNK - 1, CHUNK, CHUNK + 1, 3 * CHUNK, 3 * CHUNK + 1])(
    'a plaintext of %i bytes comes back whole',
    async (length) => {
      const plain = text(length);
      expect(await open(await seal(plain))).toEqual(plain);
      expect(await open(await seal(plain, 3))).toEqual(plain);
    },
  );

  // Bug caught: a nonce or key reused across files, which would leak the XOR of two plaintexts.
  test('the same plaintext sealed twice gives different files', async () => {
    const plain = text(20);
    expect((await seal(plain)).equals(await seal(plain))).toBe(false);
  });

  // Bug caught: a tampered, reordered, spliced or truncated file that opens: a changed byte in the
  // header, in a chunk and in a tag; two chunks swapped; a chunk repeated; the file cut at a chunk
  // boundary, mid-chunk and with the last chunk gone; bytes added at the end.
  test.each([
    ['a changed header byte', (file: Buffer) => flip(file, 10)],
    ['a changed ciphertext byte', (file: Buffer) => flip(file, 32 + 3)],
    ['a changed tag byte', (file: Buffer) => flip(file, 32 + CHUNK + 5)],
    ['two chunks swapped', (file: Buffer) => swapChunks(file, 0, 1)],
    ['a chunk repeated', (file: Buffer) => repeatChunk(file, 0)],
    ['the file cut at a chunk boundary', (file: Buffer) => file.subarray(0, 32 + 2 * (CHUNK + 16))],
    ['the file cut mid-chunk', (file: Buffer) => file.subarray(0, file.length - 5)],
    ['the last chunk removed', (file: Buffer) => file.subarray(0, file.length - (CHUNK + 16))],
    ['bytes added at the end', (file: Buffer) => Buffer.concat([file, Buffer.from([1, 2, 3])])],
  ])('%s is refused', async (_name, damage) => {
    const file = await seal(text(3 * CHUNK + 2));
    await expect(open(damage(file))).rejects.toBeInstanceOf(BackupCryptoError);
  });

  // Bug caught: a wrong key that opens, or an unknown key version that falls back to another key.
  test('a wrong key, an unknown key version and a file that is not a backup are refused', async () => {
    const file = await seal(text(20));
    await expect(open(file, () => otherKey)).rejects.toThrow('could not be decrypted');
    await expect(open(file, () => undefined)).rejects.toThrow('key version 1');
    await expect(open(Buffer.from('not a backup file at all, just text'))).rejects.toThrow(
      'not an AI Hub backup',
    );
    await expect(open(Buffer.alloc(5))).rejects.toThrow('too short');
  });

  // Bug caught: a header that makes the reader allocate without bound (chunk size 4 GiB).
  test('a header announcing an oversized chunk is refused before any allocation', async () => {
    const file = Buffer.from(await seal(text(4)));
    file.writeUInt32BE(0xffffffff, 8 + 4 + 16);
    await expect(open(file)).rejects.toThrow('chunk size is out of range');
  });

  // Bug caught: a source that fails halfway (pg_dump killed) still producing a file that opens.
  test('a source that throws leaves a file that cannot be opened', async () => {
    const failing = (async function* generate() {
      yield text(3 * CHUNK);
      throw new Error('dump failed');
    })();
    const parts: Buffer[] = [];
    await expect(
      (async () => {
        for await (const part of encryptChunks(failing, {
          rawKey,
          keyVersion: 1,
          chunkBytes: CHUNK,
        })) {
          parts.push(part);
        }
      })(),
    ).rejects.toThrow('dump failed');
    await expect(open(Buffer.concat(parts))).rejects.toBeInstanceOf(BackupCryptoError);
  });
});

const flip = (file: Buffer, at: number): Buffer => {
  const copy = Buffer.from(file);
  copy[at] = (copy[at] ?? 0) ^ 0xff;
  return copy;
};

const chunkAt = (file: Buffer, index: number): Buffer =>
  file.subarray(32 + index * (CHUNK + 16), 32 + (index + 1) * (CHUNK + 16));

const swapChunks = (file: Buffer, first: number, second: number): Buffer => {
  const copy = Buffer.from(file);
  chunkAt(file, second).copy(copy, 32 + first * (CHUNK + 16));
  chunkAt(file, first).copy(copy, 32 + second * (CHUNK + 16));
  return copy;
};

const repeatChunk = (file: Buffer, index: number): Buffer =>
  Buffer.concat([
    file.subarray(0, 32 + (index + 1) * (CHUNK + 16)),
    chunkAt(file, index),
    file.subarray(32 + (index + 1) * (CHUNK + 16)),
  ]);
