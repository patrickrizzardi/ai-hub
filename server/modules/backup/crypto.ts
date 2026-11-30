// cspell:words AIHUBBK Tink
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { ByteQueue } from './byteQueue';

/*
 * The backup file's encryption: chunked AES-256-GCM in the STREAM construction (the one age and
 * Tink use), so a dump of any size is sealed and opened one chunk at a time in bounded memory, and
 * a chunk dropped, repeated, reordered or cut off the end fails to open. This file imports nothing
 * of the hub (no database, no settings), because the restore script (scripts/restore-backup.ts)
 * runs it on a machine where the hub is gone.
 *
 * File layout, all numbers big-endian:
 *   header (32 bytes): magic "AIHUBBK" + format version 1 (8 bytes), the keyring version of
 *                      SECRETS_ENCRYPTION_KEY that sealed the file (u32), a random 16-byte salt,
 *                      the plaintext chunk size (u32)
 *   then chunks: each chunk's plaintext sealed with its 16-byte tag after it. Every chunk but the
 *   last holds exactly chunkSize bytes of plaintext; the last holds 0 to chunkSize bytes.
 *
 * Key: HKDF-SHA256 over the keyring key of that version, with the file's salt and the label
 * "ai-hub/backup/v1", so the backup key is not the key that seals the hub's secrets, and every
 * file has a key of its own: a nonce can never repeat under one key.
 * Nonce: 3 zero bytes, the chunk's index as 8 bytes, and a final byte that is 1 for the last chunk
 * and 0 for the rest. The header is every chunk's additional authenticated data. A file cut short
 * at a chunk boundary is refused, because its last chunk was sealed as not the last.
 *
 * A reader knows a chunk is the last because nothing follows it, so it holds one chunk back: both
 * directions use O(chunkSize) memory and O(n) time for n bytes. A failure throws BackupCryptoError;
 * its message names what is wrong and never holds a key or plaintext.
 */

export const BACKUP_CHUNK_BYTES = 1024 * 1024;
// the largest chunk a header may announce: a changed header cannot make a reader allocate more
const MAX_CHUNK_BYTES = 64 * 1024 * 1024;
const MAGIC = Buffer.from('AIHUBBK\u0001', 'latin1');
const SALT_BYTES = 16;
const HEADER_BYTES = MAGIC.length + 4 + SALT_BYTES + 4;
const TAG_BYTES = 16;
const NONCE_BYTES = 12;
const KEY_BYTES = 32;
const KEY_LABEL = 'ai-hub/backup/v1';

export class BackupCryptoError extends Error {}

const fileKey = (rawKey: Buffer, salt: Buffer): Buffer =>
  Buffer.from(hkdfSync('sha256', rawKey, salt, KEY_LABEL, KEY_BYTES));

const nonceOf = (index: number, isLast: boolean): Buffer => {
  const nonce = Buffer.alloc(NONCE_BYTES);
  nonce.writeBigUInt64BE(BigInt(index), 3);
  nonce[NONCE_BYTES - 1] = isLast ? 1 : 0;
  return nonce;
};

export interface EncryptOptions {
  // the raw 32-byte key of `keyVersion` from the keyring
  rawKey: Buffer;
  keyVersion: number;
  chunkBytes?: number;
}

const headerOf = (keyVersion: number, salt: Buffer, chunkBytes: number): Buffer => {
  const header = Buffer.alloc(HEADER_BYTES);
  MAGIC.copy(header, 0);
  header.writeUInt32BE(keyVersion, MAGIC.length);
  salt.copy(header, MAGIC.length + 4);
  header.writeUInt32BE(chunkBytes, MAGIC.length + 4 + SALT_BYTES);
  return header;
};

interface ChunkPosition {
  key: Buffer;
  header: Buffer;
  index: number;
  isLast: boolean;
}

const sealChunk = ({ key, header, index, isLast }: ChunkPosition, plain: Buffer): Buffer => {
  const cipher = createCipheriv('aes-256-gcm', key, nonceOf(index, isLast), {
    authTagLength: TAG_BYTES,
  });
  cipher.setAAD(header);
  return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
};

/*
 * The sealed file as a stream of pieces: the header, then a piece per chunk. If the source throws,
 * the last chunk is never produced, so the file cannot open: a dump that failed halfway is not a
 * backup.
 */
export const encryptChunks = async function* encryptChunksGenerator(
  source: AsyncIterable<Uint8Array>,
  { rawKey, keyVersion, chunkBytes = BACKUP_CHUNK_BYTES }: EncryptOptions,
): AsyncGenerator<Buffer> {
  if (!Number.isInteger(chunkBytes) || chunkBytes < 1 || chunkBytes > MAX_CHUNK_BYTES) {
    throw new BackupCryptoError(`The chunk size must be 1 to ${MAX_CHUNK_BYTES} bytes`);
  }
  const salt = randomBytes(SALT_BYTES);
  const header = headerOf(keyVersion, salt, chunkBytes);
  const key = fileKey(rawKey, salt);
  yield header;
  const queue = new ByteQueue();
  let index = 0;
  for await (const piece of source) {
    queue.push(piece);
    // a chunk is sealed as not the last only once a byte beyond it has arrived
    while (queue.size > chunkBytes) {
      yield sealChunk({ key, header, index, isLast: false }, queue.take(chunkBytes));
      index += 1;
    }
  }
  yield sealChunk({ key, header, index, isLast: true }, queue.take(queue.size));
};

export interface DecryptOptions {
  // the raw key of a keyring version, or undefined when the caller does not hold that version
  keyOfVersion: (keyVersion: number) => Buffer | undefined;
}

const readHeader = (header: Buffer): { keyVersion: number; salt: Buffer; chunkBytes: number } => {
  if (!header.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new BackupCryptoError('This is not an AI Hub backup file (its header is not recognised)');
  }
  const keyVersion = header.readUInt32BE(MAGIC.length);
  const salt = header.subarray(MAGIC.length + 4, MAGIC.length + 4 + SALT_BYTES);
  const chunkBytes = header.readUInt32BE(MAGIC.length + 4 + SALT_BYTES);
  if (chunkBytes < 1 || chunkBytes > MAX_CHUNK_BYTES) {
    throw new BackupCryptoError(
      'The backup file header is corrupt (its chunk size is out of range)',
    );
  }
  return { keyVersion, salt, chunkBytes };
};

const openChunk = ({ key, header, index, isLast }: ChunkPosition, sealed: Buffer): Buffer => {
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, nonceOf(index, isLast), {
      authTagLength: TAG_BYTES,
    });
    decipher.setAAD(header);
    decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES));
    return Buffer.concat([
      decipher.update(sealed.subarray(0, sealed.length - TAG_BYTES)),
      decipher.final(),
    ]);
  } catch {
    throw new BackupCryptoError(
      `The backup could not be decrypted at chunk ${index}: the key is wrong, or the file is corrupt, changed or cut short`,
    );
  }
};

// The plaintext of a sealed file, one chunk at a time. Throws BackupCryptoError on any failure,
// before yielding the chunk that failed.
export const decryptChunks = async function* decryptChunksGenerator(
  source: AsyncIterable<Uint8Array>,
  { keyOfVersion }: DecryptOptions,
): AsyncGenerator<Buffer> {
  const queue = new ByteQueue();
  let header: Buffer | null = null;
  let key: Buffer | null = null;
  let sealedBytes = 0;
  let index = 0;
  for await (const piece of source) {
    queue.push(piece);
    if (header === null && queue.size >= HEADER_BYTES) {
      header = queue.take(HEADER_BYTES);
      const fields = readHeader(header);
      const rawKey = keyOfVersion(fields.keyVersion);
      if (rawKey === undefined) {
        throw new BackupCryptoError(
          `This backup was sealed with key version ${fields.keyVersion}, which was not provided`,
        );
      }
      key = fileKey(rawKey, fields.salt);
      sealedBytes = fields.chunkBytes + TAG_BYTES;
    }
    if (header === null || key === null) continue;
    while (queue.size > sealedBytes) {
      yield openChunk({ key, header, index, isLast: false }, queue.take(sealedBytes));
      index += 1;
    }
  }
  if (header === null || key === null) {
    throw new BackupCryptoError('The backup file is too short to be an AI Hub backup');
  }
  if (queue.size < TAG_BYTES) {
    throw new BackupCryptoError('The backup file is cut short: its last chunk is missing');
  }
  yield openChunk({ key, header, index, isLast: true }, queue.take(queue.size));
};
