import type { Keyring } from '../secrets/crypto';
import { encryptChunks } from './crypto';
import { backupKeysOldestFirst, expiredKeys, listPrefixOf, newObjectKey } from './objects';
import { redactSecrets } from './redact';
import { clientFor, deleteObject, listObjects, sizeInBucket, uploadStream } from './s3';
import type { S3Target } from './s3';

/*
 * The backup itself, with no database of the hub and no status row, so the real round trip
 * (scripts/backup-roundtrip.ts) runs exactly this code: dump pieces in, an encrypted object in the
 * bucket out.
 *
 *  1. stream the dump through the encryption (crypto.ts) into the bucket (s3.ts): no temp file,
 *     memory bounded by the upload's parts. The encryption's last chunk is written only if the dump
 *     source ended without throwing (dump.ts throws unless pg_dump exited 0), so a failed dump
 *     leaves a file that cannot be opened, and that file is deleted.
 *  2. read it back: HEAD the object and require its size to equal the bytes sent. A mismatch
 *     fails the job and deletes the object, which is not a backup.
 *  3. only after 2, retention: delete the backups this feature wrote under the prefix that are
 *     older than the retention, never the one just made. A failed job deletes nothing but its own
 *     object.
 *
 * It never throws: a failure is a value, with an error text scrubbed of the bucket keys, the
 * encryption keys and any other secret given. If the upload is verified and only retention fails,
 * the failure carries the kept object's key and size: the backup is good.
 *
 * Time: bounded by the slower of pg_dump and the upload bandwidth (parts upload in parallel while
 * the dump is read). Memory: the upload's buffered parts (s3.ts), not the dump's size.
 */

export interface BackupJob {
  target: S3Target;
  keyPrefix: string;
  retentionDays: number;
  keyring: Keyring;
  // the dump's pieces
  dump: AsyncIterable<Uint8Array>;
  now: () => Date;
  // text to take out of any error, besides the target's keys and the keyring's (the database password)
  alsoSecret?: ReadonlyArray<string>;
  // an upload part size other than the default, for a test that needs several parts
  partBytes?: number;
  // the object's key when the caller has made it already (to log it before the upload starts)
  objectKey?: string;
  // told the bytes sent so far after each piece; see uploadStream
  onProgress?: (bytesSent: number) => void;
}

export type BackupOutcome =
  | { ok: true; objectKey: string; sizeBytes: number }
  | { ok: false; error: string; objectKey: string | null; sizeBytes: number | null };

const messageOf = (error: unknown): string =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error);

// Deletes the retention victims in parallel; answers the failures' text, or null when none failed.
const applyRetention = async (
  client: ReturnType<typeof clientFor>,
  job: BackupJob,
  keep: string,
): Promise<string | null> => {
  const listed = await listObjects(client, listPrefixOf(job.keyPrefix));
  const victims = expiredKeys({
    keyPrefix: job.keyPrefix,
    keys: backupKeysOldestFirst(
      job.keyPrefix,
      listed.map((object) => object.key),
    ),
    keep,
    now: job.now(),
    retentionDays: job.retentionDays,
  });
  const failures: Array<string> = [];
  await Promise.all(
    victims.map(async (key) => {
      try {
        await deleteObject(client, key);
      } catch (error) {
        failures.push(`${key}: ${messageOf(error)}`);
      }
    }),
  );
  return failures.length === 0 ? null : `deleting ${failures.join('; ')}`;
};

export const backupToBucket = async (job: BackupJob): Promise<BackupOutcome> => {
  const client = clientFor(job.target);
  const objectKey = job.objectKey ?? newObjectKey(job.keyPrefix, job.now());
  const secrets = [
    job.target.accessKeyId,
    job.target.secretAccessKey,
    ...[...job.keyring.keys.values()].map((key) => key.toString('base64url')),
    ...(job.alsoSecret ?? []),
  ];
  const scrubbed = (error: unknown): string => redactSecrets(messageOf(error), secrets);
  let verifiedSize: number | null = null;
  try {
    const rawKey = job.keyring.keys.get(job.keyring.current);
    if (rawKey === undefined) {
      throw new Error('The current encryption key version is not in the keyring');
    }
    const sealed = encryptChunks(job.dump, { rawKey, keyVersion: job.keyring.current });
    const bytesSent = await uploadStream(client, objectKey, sealed, {
      ...(job.partBytes === undefined ? {} : { partBytes: job.partBytes }),
      ...(job.onProgress === undefined ? {} : { onProgress: job.onProgress }),
    });
    const bytesInBucket = await sizeInBucket(client, objectKey);
    if (bytesInBucket !== bytesSent) {
      throw new Error(
        `Read-back mismatch: ${bytesSent} bytes were sent but the bucket reports ${bytesInBucket}`,
      );
    }
    verifiedSize = bytesInBucket;
    const retentionFailure = await applyRetention(client, job, objectKey);
    if (retentionFailure !== null) {
      throw new Error(
        `The backup was uploaded and verified, but retention failed: ${retentionFailure}`,
      );
    }
    return { ok: true, objectKey, sizeBytes: bytesInBucket };
  } catch (error) {
    let text = scrubbed(error);
    if (verifiedSize === null) {
      // not a backup: whatever the failed upload left in the bucket goes
      try {
        await deleteObject(client, objectKey);
      } catch (cleanupError) {
        text += ` (and the unfinished object ${objectKey} could not be deleted: ${scrubbed(cleanupError)})`;
      }
    }
    return {
      ok: false,
      error: text,
      objectKey: verifiedSize === null ? null : objectKey,
      sizeBytes: verifiedSize,
    };
  }
};
