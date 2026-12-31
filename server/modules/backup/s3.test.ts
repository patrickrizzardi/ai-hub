import { describe, expect, test } from 'bun:test';
import { clientFor, usesVirtualHostedStyle } from './s3';

/*
 * How the bucket is addressed (s3.ts): Medium tier (a wrong style is a backup that never reaches
 * the bucket on the real vendors, which the fake server in the run tests cannot show). Reads only
 * the URL a presigned request would use; nothing is sent.
 */
const target = (endpointUrl: string) => ({
  endpointUrl,
  region: 'nyc3',
  bucket: 'hub-backups',
  accessKeyId: 'AKIAEXAMPLE',
  secretAccessKey: 'secret-example-key',
});

describe('addressing', () => {
  test.each([
    ['https://nyc3.digitaloceanspaces.com', true, 'hub-backups.nyc3.digitaloceanspaces.com'],
    ['https://s3.eu-west-1.amazonaws.com', true, 'hub-backups.s3.eu-west-1.amazonaws.com'],
    ['http://127.0.0.1:9000', false, '127.0.0.1:9000'],
    ['https://localhost:9000', false, 'localhost:9000'],
    ['http://minio.example.com:9000', false, 'minio.example.com:9000'],
  ])(
    'Medium: %s (bug: a real endpoint reached path-style (AWS has only delayed removing it) or a local server reached virtual-hosted (a name that does not resolve))',
    (endpoint, virtualHosted, host) => {
      expect(usesVirtualHostedStyle(endpoint)).toBe(virtualHosted);
      const url = new URL(clientFor(target(endpoint)).file('p/backup.enc').presign());
      expect(url.host).toBe(host);
      expect(url.pathname).toBe(virtualHosted ? '/p/backup.enc' : '/hub-backups/p/backup.enc');
    },
  );
});
