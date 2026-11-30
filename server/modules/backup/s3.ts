import { S3Client } from 'bun';

/*
 * The one place the hub talks S3 (Bun's built-in client, no AWS CLI): upload a stream in parallel
 * multipart parts, read an object's size back, list, download and delete. Imports nothing of the
 * hub, because the restore script uses it too.
 *
 * Addressing. A real endpoint (https, not localhost) is reached virtual-hosted style,
 * `https://<bucket>.<endpoint host>/key` (clientFor puts the bucket into the host, as Bun needs), which is what both DigitalOcean Spaces (its documented
 * form) and AWS (https://docs.aws.amazon.com/AmazonS3/latest/userguide/VirtualHosting.html: path-style
 * is "currently" supported but its deprecation was only delayed, 2020-09-23) document. An http or
 * localhost endpoint, which is a local S3-compatible server that has no wildcard name, is reached
 * path-style, `http://host/<bucket>/key`.
 *
 * Upload. Bun's writer sends parts of PART_BYTES, up to PART_QUEUE of them at a time, while the
 * caller keeps writing. write() applies no backpressure of its own (3 GiB written without
 * flushing held 3 GB in memory), so each piece is followed by an awaited flush(), which holds the
 * process at about PART_BYTES * PART_QUEUE of buffered parts plus a piece. PART_BYTES * the 10 000
 * parts S3 allows is 640 GB, past the 100 GB the hub is sized for; Spaces' limits are the same
 * (5 MiB minimum part, 10 000 parts).
 *
 * Bun's writer completes the multipart upload even when ended with an error, so a failed upload
 * leaves an object behind: the caller deletes it (deleteObject).
 */

export const PART_BYTES = 64 * 1024 * 1024;
export const PART_QUEUE = 4;
const PART_RETRIES = 3;

export interface S3Target {
  endpointUrl: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export interface ListedObject {
  key: string;
  size: number;
  lastModified: Date | null;
}

const isLocalHost = (hostname: string): boolean =>
  hostname === 'localhost' ||
  hostname.endsWith('.localhost') ||
  hostname === '127.0.0.1' ||
  hostname === '[::1]';

// Whether the endpoint is reached with the bucket in the host name (see Addressing above).
export const usesVirtualHostedStyle = (endpointUrl: string): boolean => {
  const url = new URL(endpointUrl);
  return url.protocol === 'https:' && !isLocalHost(url.hostname);
};

// Bun's virtualHostedStyle ignores `bucket` when an endpoint is given, so the bucket goes into the
// endpoint's host itself: https://nyc3.digitaloceanspaces.com -> https://<bucket>.nyc3.digitaloceanspaces.com
const endpointFor = (target: S3Target): string => {
  if (!usesVirtualHostedStyle(target.endpointUrl)) return target.endpointUrl;
  const url = new URL(target.endpointUrl);
  return `${url.protocol}//${target.bucket}.${url.host}`;
};

export const clientFor = (target: S3Target): S3Client =>
  new S3Client({
    accessKeyId: target.accessKeyId,
    secretAccessKey: target.secretAccessKey,
    endpoint: endpointFor(target),
    region: target.region,
    bucket: target.bucket,
    virtualHostedStyle: usesVirtualHostedStyle(target.endpointUrl),
    partSize: PART_BYTES,
    queueSize: PART_QUEUE,
    retry: PART_RETRIES,
  });

/*
 * Uploads the pieces as one object and answers the bytes sent. O(n) time, bounded memory (above).
 * options.partBytes is the part size (default PART_BYTES); options.onProgress gets the bytes sent so far after each piece is written and flushed; it must be cheap
 * and must not throw.
 * If the source throws, the upload is ended and the error rethrown; the object that ends up in the
 * bucket is the caller's to delete.
 */
export const uploadStream = async (
  client: S3Client,
  key: string,
  pieces: AsyncIterable<Uint8Array>,
  options: { partBytes?: number; onProgress?: (bytesSent: number) => void } = {},
): Promise<number> => {
  const { partBytes = PART_BYTES, onProgress } = options;
  const writer = client.file(key).writer({
    partSize: partBytes,
    queueSize: PART_QUEUE,
    retry: PART_RETRIES,
  });
  let bytesSent = 0;
  try {
    for await (const piece of pieces) {
      await writer.write(piece);
      bytesSent += piece.length;
      await writer.flush();
      onProgress?.(bytesSent);
    }
  } catch (error) {
    // the upload is ended so no part is left uploading; the failure being reported is the source's
    await Promise.resolve(
      writer.end(error instanceof Error ? error : new Error(String(error))),
    ).catch(() => undefined);
    throw error;
  }
  await writer.end();
  return bytesSent;
};

// The size the bucket reports for the object, by a HEAD request; throws when it is not there.
export const sizeInBucket = async (client: S3Client, key: string): Promise<number> =>
  (await client.file(key).stat()).size;

// Every object under the prefix, following the listing's pages. O(objects).
export const listObjects = async (
  client: S3Client,
  prefix: string,
): Promise<Array<ListedObject>> => {
  const found: Array<ListedObject> = [];
  let page = await client.list({ prefix });
  for (;;) {
    for (const object of page.contents ?? []) {
      found.push({
        key: object.key,
        size: object.size ?? 0,
        lastModified: object.lastModified === undefined ? null : new Date(object.lastModified),
      });
    }
    if (page.isTruncated !== true || page.nextContinuationToken === undefined) return found;
    page = await client.list({ prefix, continuationToken: page.nextContinuationToken });
  }
};

export const downloadStream = (client: S3Client, key: string): AsyncIterable<Uint8Array> =>
  client.file(key).stream();

export const deleteObject = async (client: S3Client, key: string): Promise<void> => {
  await client.file(key).delete();
};
