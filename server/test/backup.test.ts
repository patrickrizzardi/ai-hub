import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from 'bun:test';
import { QueryTypes } from 'sequelize';
import { decryptChunks } from '../modules/backup/crypto';
import { backupTimeOf } from '../modules/backup/objects';
import { runBackup } from '../modules/backup/run';
import { claimRun, failInterruptedRun, loadRunConfig } from '../modules/backup/settings';
import { activeKeyring, SecretOpenError } from '../modules/secrets/crypto';
import { startFakeS3 } from './fakeS3';
import type { FakeS3 } from './fakeS3';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The database backup (server/modules/backup/) through the real HTTP layer, a real database and a
 * stand-in S3 server at the network boundary (fakeS3.ts). The routes are High tier (authorization,
 * credentials at rest); a run is High tier (it deletes data from the bucket and is the only copy
 * outside the machine). The real round trip against a real S3-compatible server and a real
 * pg_dump/pg_restore is scripts/backup-roundtrip.ts, which docs/backup.md describes.
 */

let h: Harness;
let admin = 0;
let ordinary = 0;
let fake: FakeS3;
let restoreEnv: () => void;

const ACCESS_KEY_ID = 'AKIATESTACCESSKEYID1';
const SECRET_ACCESS_KEY = 'tEsT/secret+access/key/value/0123456789';

const sql = async <T extends object>(text: string, bind: unknown[] = []): Promise<T[]> => {
  const { sequelize } = await import('../database/models');
  return sequelize.query<T>(text, { bind, type: QueryTypes.SELECT });
};

beforeAll(async () => {
  h = await startHarness();
  admin = await h.newUser();
  ordinary = await h.newUser();
  const previous = Bun.env['HUB_ADMIN_USER_ID'];
  Bun.env['HUB_ADMIN_USER_ID'] = String(admin);
  restoreEnv = () => {
    if (previous === undefined) delete Bun.env['HUB_ADMIN_USER_ID'];
    else Bun.env['HUB_ADMIN_USER_ID'] = previous;
  };
  fake = startFakeS3('hub-backups');
});

afterAll(async () => {
  restoreEnv();
  fake.stop();
  await h.stop();
});

const resetSettings = async (): Promise<void> => {
  await sql(`UPDATE "backupSettings" SET
      "endpointUrl" = NULL, "region" = NULL, "bucket" = NULL, "keyPrefix" = '',
      "runTime" = '03:00', "retentionDays" = 14,
      "accessKeyIdCiphertext" = NULL, "accessKeyIdNonce" = NULL, "accessKeyIdKeyVersion" = NULL,
      "secretAccessKeyCiphertext" = NULL, "secretAccessKeyNonce" = NULL, "secretAccessKeyKeyVersion" = NULL,
      "lastRunStartedAt" = NULL, "lastRunFinishedAt" = NULL, "lastRunResult" = NULL,
      "lastRunSizeBytes" = NULL, "lastRunError" = NULL, "lastRunObjectKey" = NULL,
      "lastSuccessSizeBytes" = NULL, "lastSuccessDurationMs" = NULL, "lastRunUploadedBytes" = NULL`);
};

beforeEach(resetSettings);

afterEach(() => {
  fake.objects.clear();
  fake.partSizes.length = 0;
  fake.shortenStoredBytesBy = 0;
  fake.failCompleteWith = null;
});

const FULL_SETTINGS = {
  endpointUrl: 'https://nyc3.digitaloceanspaces.com',
  region: 'nyc3',
  bucket: 'hub-backups',
  keyPrefix: 'hub/prod',
  accessKeyId: ACCESS_KEY_ID,
  secretAccessKey: SECRET_ACCESS_KEY,
};

describe('who may use the backup routes', () => {
  // Bug caught: a route that forgets the admin check (every route, read and write), or an answer
  // that differs by whether a backup is configured, which tells a non-admin about the config.
  test('a user who is not the hub admin is refused, with the same answer whatever is configured', async () => {
    const refusals: Array<[number, unknown]> = [];
    for (const method of ['GET', 'PATCH'] as const) {
      const before = await h.api(
        ordinary,
        method,
        '/api/v1/backup',
        method === 'PATCH' ? { retentionDays: 3 } : undefined,
      );
      refusals.push([before.status, before.json]);
    }
    await h.api(admin, 'PATCH', '/api/v1/backup', FULL_SETTINGS);
    for (const method of ['GET', 'PATCH'] as const) {
      const after = await h.api(
        ordinary,
        method,
        '/api/v1/backup',
        method === 'PATCH' ? { retentionDays: 3 } : undefined,
      );
      refusals.push([after.status, after.json]);
    }
    expect(refusals.map(([status]) => status)).toEqual([403, 403, 403, 403]);
    for (const [, body] of refusals) expect(body).toEqual({ error: 'Not allowed' });
    // and the refused PATCH changed nothing
    expect((await h.api(admin, 'GET', '/api/v1/backup')).json.retentionDays).toBe(14);
  });

  // Bug caught: with HUB_ADMIN_USER_ID unset everyone (or the first user) reads as admin.
  test('with no hub admin set, nobody may use them', async () => {
    delete Bun.env['HUB_ADMIN_USER_ID'];
    try {
      expect((await h.api(admin, 'GET', '/api/v1/backup')).status).toBe(403);
    } finally {
      Bun.env['HUB_ADMIN_USER_ID'] = String(admin);
    }
  });
});

describe('the settings', () => {
  // Bug caught: an invalid value stored, or its error not naming the field (the Settings page
  // shows each issue under its field).
  test.each([
    ['endpointUrl', 'http://nyc3.digitaloceanspaces.com'],
    ['endpointUrl', 'https://nyc3.digitaloceanspaces.com/some/path'],
    ['endpointUrl', 'https://user:pass@nyc3.digitaloceanspaces.com'],
    ['endpointUrl', 'not a url'],
    ['region', 'NYC 3'],
    ['bucket', 'my.bucket'],
    ['bucket', 'ab'],
    ['bucket', 'Has_Upper'],
    ['keyPrefix', '/leading'],
    ['keyPrefix', 'a/../b'],
    ['accessKeyId', 'has space'],
    ['accessKeyId', ''],
    ['secretAccessKey', 'line\nbreak'],
    ['runTime', '24:00'],
    ['runTime', '3:00'],
    ['runTime', null],
    ['retentionDays', 0],
    ['retentionDays', 1.5],
    ['retentionDays', '14'],
    ['retentionDays', null],
    ['retentionDays', 3651],
  ])('%s of %j is refused, naming the field', async (field, value) => {
    const response = await h.api(admin, 'PATCH', '/api/v1/backup', { [field]: value });
    expect(response.status).toBe(400);
    expect(response.json.issues.map((issue: { path: string }) => issue.path)).toEqual([field]);
  });

  test('a field the page does not have is refused', async () => {
    expect((await h.api(admin, 'PATCH', '/api/v1/backup', { enabled: true })).status).toBe(400);
  });

  // Bug caught: DigitalOcean's displayed address (the bucket already in the host) saved, then
  // failing at run time with the bucket in the address twice. Checked in one place, so it must hold
  // whichever of the two fields is saved last, and in one save of both; a refused save stores
  // nothing; an endpoint that merely resembles the bucket is not refused.
  test('an endpoint whose host starts with the bucket is refused on endpointUrl, whichever field is saved', async () => {
    const wording =
      'Remove the bucket name from the endpoint and put it in Bucket, e.g. https://nyc3.digitaloceanspaces.com';
    const withBucket = 'https://hub-backups.nyc3.digitaloceanspaces.com';
    const refusedOnEndpoint = (response: { status: number; json: any }): void => {
      expect(response.status).toBe(400);
      expect(response.json.issues).toEqual([{ path: 'endpointUrl', message: wording }]);
    };

    // the endpoint saved with a bucket already stored
    await h.api(admin, 'PATCH', '/api/v1/backup', { bucket: 'hub-backups' });
    refusedOnEndpoint(await h.api(admin, 'PATCH', '/api/v1/backup', { endpointUrl: withBucket }));
    expect((await h.api(admin, 'GET', '/api/v1/backup')).json.endpointUrl).toBeNull();

    // the bucket saved with an endpoint already stored
    await resetSettings();
    expect(
      (await h.api(admin, 'PATCH', '/api/v1/backup', { endpointUrl: withBucket })).status,
    ).toBe(200);
    refusedOnEndpoint(await h.api(admin, 'PATCH', '/api/v1/backup', { bucket: 'hub-backups' }));
    expect((await h.api(admin, 'GET', '/api/v1/backup')).json.bucket).toBeNull();

    // both in one save
    await resetSettings();
    refusedOnEndpoint(
      await h.api(admin, 'PATCH', '/api/v1/backup', {
        endpointUrl: withBucket,
        bucket: 'hub-backups',
      }),
    );

    // not refused: another bucket, the bare endpoint, and clearing the endpoint
    await resetSettings();
    for (const body of [
      { endpointUrl: withBucket, bucket: 'hub-backups-2' },
      { endpointUrl: 'https://nyc3.digitaloceanspaces.com', bucket: 'hub-backups' },
      { endpointUrl: null },
    ]) {
      expect((await h.api(admin, 'PATCH', '/api/v1/backup', body)).status).toBe(200);
    }
  });

  // Bug caught: the access key id or the secret leaking from any answer or the push, stored in
  // clear, or opening when copied from one field to the other.
  test('the keys are write-only: sealed at rest, bound to their field, never returned or pushed', async () => {
    const socket = h.connect(admin);
    await socket.opened;
    const saved = await h.api(admin, 'PATCH', '/api/v1/backup', FULL_SETTINGS);
    expect(saved.status).toBe(200);
    expect(saved.json).toMatchObject({
      endpointUrl: 'https://nyc3.digitaloceanspaces.com',
      bucket: 'hub-backups',
      keyPrefix: 'hub/prod',
      accessKeyIdSet: true,
      secretAccessKeySet: true,
      configured: true,
      runTime: '03:00',
      retentionDays: 14,
      status: { state: 'never', error: null },
    });
    const pushed = await socket.next((m) => m.type === 'rowUpdated' && m.kind === 'backup');
    const got = await h.api(admin, 'GET', '/api/v1/backup');
    for (const text of [saved.text, got.text, JSON.stringify(pushed)]) {
      expect(text).not.toContain(ACCESS_KEY_ID);
      expect(text).not.toContain(SECRET_ACCESS_KEY);
    }
    expect(pushed.row).toEqual(saved.json);

    const [stored] = await sql<{
      accessKeyIdCiphertext: Buffer;
      secretAccessKeyCiphertext: Buffer;
      accessKeyIdNonce: Buffer;
      accessKeyIdKeyVersion: number;
    }>(`SELECT * FROM "backupSettings"`);
    expect(stored?.accessKeyIdCiphertext.includes(Buffer.from(ACCESS_KEY_ID))).toBe(false);
    expect(stored?.secretAccessKeyCiphertext.includes(Buffer.from(SECRET_ACCESS_KEY))).toBe(false);
    expect((await loadRunConfig()).target).toMatchObject({
      accessKeyId: ACCESS_KEY_ID,
      secretAccessKey: SECRET_ACCESS_KEY,
    });

    // copy the access key id's sealed value onto the secret's columns: it must not open there
    await sql(
      `UPDATE "backupSettings" SET "secretAccessKeyCiphertext" = "accessKeyIdCiphertext",
         "secretAccessKeyNonce" = "accessKeyIdNonce", "secretAccessKeyKeyVersion" = "accessKeyIdKeyVersion"`,
    );
    await expect(loadRunConfig()).rejects.toBeInstanceOf(SecretOpenError);

    // null clears a key
    const cleared = await h.api(admin, 'PATCH', '/api/v1/backup', {
      accessKeyId: null,
      secretAccessKey: null,
    });
    expect(cleared.json).toMatchObject({
      accessKeyIdSet: false,
      secretAccessKeySet: false,
      configured: false,
    });
    await socket.close();
  });

  // Bug caught: a push to a non-admin, or a save that returns less than the full row, or a
  // normalised value (a trailing slash on the endpoint, on the prefix) stored as typed.
  test('a save returns the whole row, normalised, and pushes it to the admin only', async () => {
    const ordinarySocket = h.connect(ordinary);
    await ordinarySocket.opened;
    const adminSocket = h.connect(admin);
    await adminSocket.opened;
    const saved = await h.api(admin, 'PATCH', '/api/v1/backup', {
      endpointUrl: 'https://s3.eu-west-1.amazonaws.com/',
      keyPrefix: 'hub/prod//',
      retentionDays: 30,
      runTime: '14:45',
    });
    expect(saved.json).toMatchObject({
      endpointUrl: 'https://s3.eu-west-1.amazonaws.com',
      keyPrefix: 'hub/prod',
      retentionDays: 30,
      runTime: '14:45',
      region: null,
    });
    await adminSocket.next((m) => m.type === 'rowUpdated' && m.kind === 'backup');
    expect(ordinarySocket.received.some((m) => m.kind === 'backup')).toBe(false);
    await ordinarySocket.close();
    await adminSocket.close();
  });
});

describe('a run', () => {
  const DUMP_BYTES = 12 * 1024 * 1024;
  const dumpOf = (bytes: Buffer, failWith?: string): (() => AsyncIterable<Uint8Array>) =>
    async function* dump() {
      for (let at = 0; at < bytes.length; at += 64 * 1024) yield bytes.subarray(at, at + 64 * 1024);
      if (failWith !== undefined) throw new Error(failWith);
    };

  const configure = async (): Promise<void> => {
    await h.api(admin, 'PATCH', '/api/v1/backup', { ...FULL_SETTINGS, retentionDays: 14 });
    // the settings boundary takes https only; the stand-in server is http on loopback
    await sql(`UPDATE "backupSettings" SET "endpointUrl" = $1`, [fake.endpoint]);
  };

  const readBack = async (key: string): Promise<Buffer> => {
    const sealed = fake.objects.get(key)?.bytes;
    if (sealed === undefined) throw new Error(`${key} is not in the bucket`);
    const keyring = activeKeyring();
    const parts: Buffer[] = [];
    for await (const part of decryptChunks(
      (async function* one() {
        yield sealed;
      })(),
      { keyOfVersion: (version) => keyring.keys.get(version) },
    )) {
      parts.push(part);
    }
    return Buffer.concat(parts);
  };

  const status = async () => (await h.api(admin, 'GET', '/api/v1/backup')).json.status;
  const oldBackup = (daysAgo: number, prefix = 'hub/prod'): string => {
    const when = new Date(Date.now() - daysAgo * 24 * 3600 * 1000)
      .toISOString()
      .replace(/[-:]/g, '')
      .replace(/\.\d+Z$/, 'Z');
    return `${prefix}/hub-backup-${when}-deadbeef.dump.enc`;
  };
  // the readable name a run writes now, for an object made `daysAgo` days ago
  const newFormatBackup = (daysAgo: number, prefix = 'hub/prod'): string =>
    `${prefix}/hub-backup-${new Date(Date.now() - daysAgo * 24 * 3600 * 1000)
      .toISOString()
      .replace(/\.\d+Z$/, 'Z')
      .replace('T', '-T-')
      .replaceAll(':', '-')}-deadbeef.dump.enc`;
  const put = (key: string): void => {
    fake.objects.set(key, { bytes: new Uint8Array(5), lastModified: new Date() });
  };

  // Bug caught: a dump that is not what is restored (corrupted by the stream, the encryption or the
  // multipart join), a multipart upload that is not multipart, a missing read-back, retention that
  // deletes anything but this feature's own expired objects or the new one, a status that does not
  // reach the page.
  test('uploads the dump encrypted in parts, reads it back, then deletes only expired own objects', async () => {
    await configure();
    const dump = Buffer.alloc(DUMP_BYTES, 0x5a);
    crypto.getRandomValues(dump.subarray(0, 1024 * 1024));
    const expired = newFormatBackup(20);
    const expiredOldFormat = oldBackup(21);
    const young = oldBackup(3);
    const strangers = [
      'hub/prod/readme.txt',
      oldBackup(40, 'hub/prod/archive'),
      oldBackup(40, 'hub/other'),
    ];
    for (const key of [expired, expiredOldFormat, young, ...strangers]) put(key);
    const socket = h.connect(admin);
    await socket.opened;

    const report = await runBackup({ startDump: dumpOf(dump), partBytes: 5 * 1024 * 1024 });

    expect(report).toMatchObject({ outcome: 'succeeded', error: null });
    if (report.outcome === 'skipped' || report.objectKey === null)
      throw new Error('no object made');
    expect(backupTimeOf('hub/prod', report.objectKey)).not.toBeNull();
    expect(report.objectKey).toMatch(/hub-backup-\d{4}-\d{2}-\d{2}-T-\d{2}-\d{2}-\d{2}Z-/);
    // several parts, each at least the 5 MiB S3 minimum but the last
    expect(fake.partSizes.length).toBeGreaterThanOrEqual(3);
    expect(fake.partSizes.slice(0, -1).every((size) => size === 5 * 1024 * 1024)).toBe(true);
    // what was uploaded is not the dump, and opens to it
    const stored = fake.objects.get(report.objectKey)?.bytes ?? new Uint8Array();
    expect(Buffer.from(stored).includes(dump.subarray(0, 4096))).toBe(false);
    expect((await readBack(report.objectKey)).equals(dump)).toBe(true);
    // retention: an expired backup of either name format goes, the others stay
    expect([...fake.objects.keys()].toSorted()).toEqual(
      [young, ...strangers, report.objectKey].toSorted(),
    );
    expect(await status()).toMatchObject({
      state: 'succeeded',
      sizeBytes: stored.length,
      error: null,
      objectKey: report.objectKey,
    });
    expect((await status()).durationMs).toBeGreaterThanOrEqual(0);
    // the page was told the run started and ended
    await socket.next((m) => m.kind === 'backup' && m.row.status.state === 'running');
    await socket.next((m) => m.kind === 'backup' && m.row.status.state === 'succeeded');
    await socket.close();
  });

  const progressFrames = (messages: ReadonlyArray<{ kind?: string; row?: any }>) =>
    messages.filter(
      (m) =>
        m.kind === 'backup' && m.row.status.state === 'running' && m.row.status.bytesUploaded > 0,
    );

  // Bug caught: no progress reaching the page during a run, an unthrottled push on every piece (a
  // database write and a frame per MiB), progress sent to a user who is not the admin, a running
  // view with no start time or last-success size to measure against, progress left on a finished
  // run, and a run that logs no start or success line, or logs a secret.
  test('pushes the upload progress to the admin only, throttled, and logs a start and a success line', async () => {
    await configure();
    const dump = Buffer.alloc(6 * 1024 * 1024, 0x5a);
    const adminSocket = h.connect(admin);
    const ordinarySocket = h.connect(ordinary);
    await Promise.all([adminSocket.opened, ordinarySocket.opened]);
    const logged = spyOn(console, 'log').mockImplementation(() => undefined);
    let first: Awaited<ReturnType<typeof runBackup>>;
    let lines: Array<string>;
    try {
      first = await runBackup({ startDump: dumpOf(dump), progressIntervalMs: 3_600_000 });
    } finally {
      lines = logged.mock.calls.map((call) => String(call[0]));
      logged.mockRestore();
    }
    if (first.outcome !== 'succeeded' || first.objectKey === null)
      throw new Error('no object made');
    await adminSocket.next((m) => m.kind === 'backup' && m.row.status.state === 'succeeded');

    // an hour between pushes: the first progress report gets through, the rest are held back
    expect(progressFrames(adminSocket.received)).toHaveLength(1);
    const [midRun] = progressFrames(adminSocket.received);
    expect(midRun?.row.status.startedAt).not.toBeNull();
    expect(midRun?.row.status.bytesUploaded).toBeGreaterThan(0);
    const finished = await status();
    expect(finished).toMatchObject({ state: 'succeeded', bytesUploaded: null });
    expect(finished.lastSuccessSizeBytes).toBe(finished.sizeBytes);
    expect(finished.lastSuccessDurationMs).toBe(finished.durationMs);
    expect(midRun?.row.status.bytesUploaded).toBeLessThanOrEqual(finished.sizeBytes);
    // the admin's page is told the run started (zero bytes) and the end
    expect(
      adminSocket.received.some(
        (m) =>
          m.kind === 'backup' &&
          m.row.status.state === 'running' &&
          m.row.status.bytesUploaded === 0,
      ),
    ).toBe(true);
    expect(ordinarySocket.received.some((m) => m.kind === 'backup')).toBe(false);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(`Database backup started: ${first.objectKey}`);
    expect(lines[1]).toMatch(
      new RegExp(
        `^Database backup succeeded: ${first.objectKey}, ${finished.sizeBytes} bytes, \\d+ ms$`,
      ),
    );
    expect(lines.join('\n')).not.toContain(SECRET_ACCESS_KEY);

    // with no wait between pushes every piece is reported: the interval is what held them back
    adminSocket.received.length = 0;
    await runBackup({ startDump: dumpOf(dump), progressIntervalMs: 0 });
    await adminSocket.next((m) => m.kind === 'backup' && m.row.status.state === 'succeeded');
    expect(progressFrames(adminSocket.received).length).toBeGreaterThan(1);
    await adminSocket.close();
    await ordinarySocket.close();
  });

  // Bug caught: the last successful size kept in the columns a failed run overwrites, so the banner
  // has nothing to measure against right after a failure; a running view that drops it.
  test('the size of the last success survives a failed run and shows while the next one runs', async () => {
    await configure();
    const first = await runBackup({ startDump: dumpOf(Buffer.alloc(2048, 3)) });
    if (first.outcome !== 'succeeded') throw new Error('the first run did not succeed');
    const { sizeBytes: successSize, durationMs: successDuration } = await status();
    expect(successSize).toBeGreaterThan(0);
    expect(successDuration).toBeGreaterThanOrEqual(0);
    expect((await status()).lastSuccessDurationMs).toBe(successDuration);

    const logged = spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await runBackup({ startDump: dumpOf(Buffer.alloc(2048, 3), 'pg_dump: stopped') });
    } finally {
      logged.mockRestore();
    }
    expect(await status()).toMatchObject({
      state: 'failed',
      sizeBytes: null,
      bytesUploaded: null,
      lastSuccessSizeBytes: successSize,
      lastSuccessDurationMs: successDuration,
    });

    expect(await claimRun(new Date())).toBe(true);
    expect(await status()).toMatchObject({
      state: 'running',
      sizeBytes: null,
      bytesUploaded: 0,
      lastSuccessSizeBytes: successSize,
      lastSuccessDurationMs: successDuration,
    });
    expect((await status()).startedAt).not.toBeNull();
  });

  // Bug caught: a vendor that answers 200 and stores less (the read-back skipped) counted as a
  // good backup, or its retention run anyway and deleting the only good copy.
  test('a size mismatch on read-back fails the run, deletes the bad object and deletes nothing else', async () => {
    await configure();
    const expired = oldBackup(20);
    put(expired);
    fake.shortenStoredBytesBy = 1;
    const logged = spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const report = await runBackup({ startDump: dumpOf(Buffer.alloc(1024, 1)) });
      expect(report).toMatchObject({ outcome: 'failed', objectKey: null });
    } finally {
      logged.mockRestore();
    }
    expect([...fake.objects.keys()]).toEqual([expired]);
    expect(await status()).toMatchObject({ state: 'failed', objectKey: null });
    expect((await status()).error).toContain('Read-back mismatch');
  });

  // Bug caught: a dump that fails halfway (pg_dump killed, bad password) leaving a partial object
  // that looks like a backup, retention deleting older backups anyway, or the error carrying a
  // secret into the status the page shows.
  test('a failed dump leaves no object, deletes nothing and records an error without secrets', async () => {
    await configure();
    const expired = oldBackup(20);
    put(expired);
    const logged = spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const report = await runBackup({
        startDump: dumpOf(
          Buffer.alloc(2048, 1),
          `pg_dump: error: connection failed for ${SECRET_ACCESS_KEY}`,
        ),
      });
      expect(report).toMatchObject({ outcome: 'failed', objectKey: null });
      expect(JSON.stringify(logged.mock.calls)).not.toContain(SECRET_ACCESS_KEY);
    } finally {
      logged.mockRestore();
    }
    expect([...fake.objects.keys()]).toEqual([expired]);
    const failed = await status();
    expect(failed.state).toBe('failed');
    expect(failed.error).toContain('connection failed for [redacted]');
    expect(failed.error).not.toContain(SECRET_ACCESS_KEY);
  });

  // Bug caught (High tier, data integrity): a throw after the claim (the dump cannot even start)
  // leaving the status row 'running' for good, which blocks every later run until a restart.
  test('a run whose dump cannot start is closed as failed, not left running', async () => {
    await configure();
    const logged = spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const report = await runBackup({
        startDump: () => {
          throw new Error('POSTGRES_PASSWORD is not set');
        },
      });
      expect(report).toMatchObject({ outcome: 'failed', objectKey: null });
    } finally {
      logged.mockRestore();
    }
    expect(await status()).toMatchObject({ state: 'failed' });
    expect(await claimRun(new Date())).toBe(true);
  });

  // Bug caught (High tier, data integrity): a run the hub's last process left 'running' (killed
  // mid-run) blocking every later run for good, or the start-up close rewriting a run that had
  // already ended or never started.
  test('a run left going by a stopped hub is closed as failed at start-up, and only that one', async () => {
    await configure();
    expect(await failInterruptedRun(new Date())).toBe(false);
    expect(await status()).toMatchObject({ state: 'never' });

    expect(await claimRun(new Date())).toBe(true);
    expect(await failInterruptedRun(new Date())).toBe(true);
    const closed = await status();
    expect(closed).toMatchObject({ state: 'failed' });
    expect(closed.error).toContain('Interrupted');
    expect(closed.finishedAt).not.toBeNull();
    const closedError = closed.error;

    expect(await failInterruptedRun(new Date())).toBe(false);
    expect((await status()).error).toBe(closedError);
    expect(await claimRun(new Date())).toBe(true);
  });

  // Bug caught: a bucket that refuses the completing request counted as uploaded.
  test('a bucket that fails the upload fails the run', async () => {
    await configure();
    fake.failCompleteWith = 500;
    const logged = spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const report = await runBackup({
        startDump: dumpOf(Buffer.alloc(6 * 1024 * 1024, 2)),
        partBytes: 5 * 1024 * 1024,
      });
      expect(report.outcome).toBe('failed');
    } finally {
      logged.mockRestore();
    }
    expect(fake.objects.size).toBe(0);
    expect((await status()).state).toBe('failed');
  });

  // Bug caught: two runs at once (a tick during a long run, a second hub process), or a run that
  // starts with nothing configured.
  test('does not start while a run is going, nor when not configured', async () => {
    expect(await runBackup({ startDump: dumpOf(Buffer.alloc(1)) })).toMatchObject({
      outcome: 'skipped',
      reason: 'the backup is not configured',
    });
    await configure();
    expect(await claimRun(new Date())).toBe(true);
    expect(await claimRun(new Date())).toBe(false);
    expect(await runBackup({ startDump: dumpOf(Buffer.alloc(1)) })).toMatchObject({
      outcome: 'skipped',
      reason: 'a run is already going',
    });
    expect(fake.objects.size).toBe(0);
  });
});
