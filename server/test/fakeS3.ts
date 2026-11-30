/*
 * A stand-in S3 server for the tests, at the network boundary (Bun's S3Client talks to it over
 * http, path-style or virtual-hosted style by the Host header): put, multipart (initiate, part,
 * complete, abort), head, get, list-v2 (paginated) and delete, one bucket. It keeps every object's
 * bytes in memory, so it is for small test objects. It records each uploaded part's size
 * (`partSizes`), and a test can make it lie or fail: `failCompleteWith` answers every completing
 * request with that error status, `shortenStoredBytesBy` stores fewer bytes than were sent (a vendor
 * that loses data after a 200), `listPageSize` makes the listing paginate.
 *
 * It checks that a request is signed (an Authorization header) and nothing else about the signature:
 * what is under test is the hub's use of the protocol, not Bun's signing.
 */

interface StoredObject {
  bytes: Uint8Array;
  lastModified: Date;
}

interface Upload {
  key: string;
  parts: Map<number, Uint8Array>;
}

export interface FakeS3 {
  endpoint: string;
  readonly bucket: string;
  readonly objects: Map<string, StoredObject>;
  readonly partSizes: Array<number>;
  readonly openUploads: Map<string, Upload>;
  // how many keys a list answers per page, so a test can make the listing paginate
  listPageSize: number;
  failCompleteWith: number | null;
  shortenStoredBytesBy: number;
  stop: () => void;
}

const xmlEscape = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

const xml = (body: string, status = 200): Response =>
  new Response(`<?xml version="1.0" encoding="UTF-8"?>${body}`, {
    status,
    headers: { 'content-type': 'application/xml' },
  });

const errorXml = (code: string, status: number): Response =>
  xml(`<Error><Code>${code}</Code></Error>`, status);

const joinParts = (upload: Upload): Uint8Array => {
  const ordered = [...upload.parts.entries()].toSorted(([first], [second]) => first - second);
  const joined = new Uint8Array(ordered.reduce((sum, [, part]) => sum + part.length, 0));
  let offset = 0;
  for (const [, part] of ordered) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
};

export const startFakeS3 = (bucket = 'test-bucket'): FakeS3 => {
  const objects = new Map<string, StoredObject>();
  const openUploads = new Map<string, Upload>();
  const fake: FakeS3 = {
    endpoint: '',
    bucket,
    objects,
    partSizes: [],
    openUploads,
    listPageSize: 1000,
    failCompleteWith: null,
    shortenStoredBytesBy: 0,
    stop: () => undefined,
  };
  let uploadCounter = 0;

  const store = (key: string, bytes: Uint8Array): void => {
    objects.set(key, {
      bytes: bytes.subarray(0, bytes.length - fake.shortenStoredBytesBy),
      lastModified: new Date(),
    });
  };

  const list = (query: URLSearchParams): Response => {
    const prefix = query.get('prefix') ?? '';
    const matching = [...objects.keys()].filter((name) => name.startsWith(prefix)).toSorted();
    const from = Number(query.get('continuation-token') ?? 0);
    const keys = matching.slice(from, from + fake.listPageSize);
    const truncated = from + keys.length < matching.length;
    const contents = keys
      .map((name) => {
        const object = objects.get(name);
        return `<Contents><Key>${xmlEscape(name)}</Key><LastModified>${object?.lastModified.toISOString()}</LastModified><Size>${object?.bytes.length}</Size></Contents>`;
      })
      .join('');
    const next = truncated
      ? `<NextContinuationToken>${from + keys.length}</NextContinuationToken>`
      : '';
    return xml(
      `<ListBucketResult><Name>${bucket}</Name><Prefix>${xmlEscape(prefix)}</Prefix><KeyCount>${keys.length}</KeyCount><MaxKeys>1000</MaxKeys><IsTruncated>${truncated}</IsTruncated>${next}${contents}</ListBucketResult>`,
    );
  };

  // initiate, part, complete and abort; null when the request is not a multipart one
  const multipart = async (
    request: Request,
    key: string,
    query: URLSearchParams,
  ): Promise<Response | null> => {
    const uploadId = query.get('uploadId');
    if (request.method === 'POST' && query.has('uploads')) {
      uploadCounter += 1;
      const newId = `upload-${uploadCounter}`;
      openUploads.set(newId, { key, parts: new Map() });
      return xml(
        `<InitiateMultipartUploadResult><Bucket>${bucket}</Bucket><Key>${xmlEscape(key)}</Key><UploadId>${newId}</UploadId></InitiateMultipartUploadResult>`,
      );
    }
    if (uploadId === null) return null;
    const upload = openUploads.get(uploadId);
    if (upload === undefined) return errorXml('NoSuchUpload', 404);
    if (request.method === 'PUT') {
      const bytes = new Uint8Array(await request.arrayBuffer());
      upload.parts.set(Number(query.get('partNumber')), bytes);
      fake.partSizes.push(bytes.length);
      return new Response(null, { status: 200, headers: { etag: `"part-${bytes.length}"` } });
    }
    if (request.method === 'DELETE') {
      openUploads.delete(uploadId);
      return new Response(null, { status: 204 });
    }
    if (request.method !== 'POST') return null;
    if (fake.failCompleteWith !== null) return errorXml('InternalError', fake.failCompleteWith);
    store(upload.key, joinParts(upload));
    openUploads.delete(uploadId);
    return xml(
      `<CompleteMultipartUploadResult><Bucket>${bucket}</Bucket><Key>${xmlEscape(upload.key)}</Key><ETag>"done"</ETag></CompleteMultipartUploadResult>`,
    );
  };

  const objectRequest = async (request: Request, key: string): Promise<Response> => {
    if (request.method === 'PUT') {
      store(key, new Uint8Array(await request.arrayBuffer()));
      return new Response(null, { status: 200, headers: { etag: '"single"' } });
    }
    if (request.method === 'DELETE') {
      objects.delete(key);
      return new Response(null, { status: 204 });
    }
    if (request.method !== 'HEAD' && request.method !== 'GET') {
      return errorXml('NotImplemented', 501);
    }
    const object = objects.get(key);
    if (object === undefined) {
      return request.method === 'HEAD'
        ? new Response(null, { status: 404 })
        : errorXml('NoSuchKey', 404);
    }
    const headers = {
      'content-length': String(object.bytes.length),
      'last-modified': object.lastModified.toUTCString(),
      etag: '"stored"',
    };
    return new Response(request.method === 'HEAD' ? null : object.bytes, { headers });
  };

  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      if (request.headers.get('authorization') === null) return errorXml('AccessDenied', 403);
      const url = new URL(request.url);
      // virtual-hosted style (<bucket>.host/key) or path style (host/<bucket>/key)
      const virtualHosted = url.hostname.startsWith(`${bucket}.`);
      const segments = url.pathname.slice(1).split('/');
      const bucketName = virtualHosted ? bucket : segments.shift();
      if (bucketName !== bucket) return errorXml('NoSuchBucket', 404);
      const key = decodeURIComponent(segments.join('/'));
      if (key === '' && request.method === 'GET') return list(url.searchParams);
      return (await multipart(request, key, url.searchParams)) ?? objectRequest(request, key);
    },
  });

  fake.endpoint = `http://127.0.0.1:${server.port}`;
  fake.stop = (): void => {
    server.stop(true).catch(() => undefined);
  };
  return fake;
};
