// cspell:words psqlrc PGDMP AIHUBBK
/*
 * The real round trip of the database backup, outside the test suite (it needs a real S3-compatible
 * server, real PostgreSQL 16 client programs and a PostgreSQL to make scratch databases on):
 *
 *   1. makes a scratch source database with rows (including a table of random bytes) and records
 *      each table's row count and a checksum of its content;
 *   2. runs the hub's backup engine (server/modules/backup/engine.ts) on it with the real pg_dump,
 *      into the bucket, with older objects already there, and checks the encrypted object, the
 *      read-back and that retention deleted only the old own object;
 *   3. runs scripts/restore-backup.ts as a child process into a second scratch database and
 *      compares every table's row count and checksum with the source;
 *   4. checks the restore refuses a non-empty target, and that a wrong key restores nothing.
 *
 *   BACKUP_S3_ENDPOINT BACKUP_S3_REGION BACKUP_S3_BUCKET BACKUP_S3_ACCESS_KEY_ID
 *   BACKUP_S3_SECRET_ACCESS_KEY  the bucket (made already); objects under hub-roundtrip-<random>/
 *   ROUNDTRIP_PG_ADMIN_URL       postgres://user:password@host:port/postgres, a role that may CREATE DATABASE
 *   HUB_PG_BIN_DIR               the directory of pg_dump, pg_restore and psql, version 16 or newer
 *   ROUNDTRIP_PART_MIB           the upload part size in MiB, default 5 (S3's minimum, so a small dump is
 *                                still several parts); 64 is the hub's own
 *   bun scripts/backup-roundtrip.ts [megabytes of random data, default 60]
 *
 * It deletes what it made, the scratch databases and the bucket objects. Exit 0 only if every
 * check passed.
 */
import { randomBytes } from 'node:crypto';
import { pgBinDir, pgDumpCommand, runDump } from '../server/modules/backup/dump';
import type { DumpConnection } from '../server/modules/backup/dump';
import { backupToBucket } from '../server/modules/backup/engine';
import { newObjectKey } from '../server/modules/backup/objects';
import { clientFor, deleteObject, listObjects } from '../server/modules/backup/s3';
import { keyringFrom } from '../server/modules/secrets/crypto';

const need = (name: string): string => {
  const value = Bun.env[name];
  if (value === undefined || value === '') throw new Error(`${name} is not set`);
  return value;
};

const adminUrl = new URL(need('ROUNDTRIP_PG_ADMIN_URL'));
const target = {
  endpointUrl: need('BACKUP_S3_ENDPOINT'),
  region: need('BACKUP_S3_REGION'),
  bucket: need('BACKUP_S3_BUCKET'),
  accessKeyId: need('BACKUP_S3_ACCESS_KEY_ID'),
  secretAccessKey: need('BACKUP_S3_SECRET_ACCESS_KEY'),
};
const megabytes = Number(Bun.argv[2] ?? 60);
const suffix = randomBytes(4).toString('hex');
const sourceName = `roundtrip_src_${suffix}`;
const restoredName = `roundtrip_dst_${suffix}`;
const emptyName = `roundtrip_empty_${suffix}`;
const prefix = `hub-roundtrip-${suffix}`;
const secretsKey = randomBytes(32).toString('base64url');
const wrongKey = randomBytes(32).toString('base64url');

const urlOf = (database: string): string => {
  const url = new URL(adminUrl);
  url.pathname = `/${database}`;
  return url.toString();
};

const pgEnv = (): Record<string, string> => ({
  PATH: Bun.env['PATH'] ?? '',
  ...(Bun.env['LD_LIBRARY_PATH'] === undefined
    ? {}
    : { LD_LIBRARY_PATH: Bun.env['LD_LIBRARY_PATH'] }),
  PGPASSWORD: decodeURIComponent(adminUrl.password),
});

const psql = async (database: string, sql: string): Promise<string> => {
  const child = Bun.spawn(
    [
      `${pgBinDir()}/psql`,
      urlOf(database).replace(/:[^:@/]*@/, '@'),
      '--no-psqlrc',
      '-v',
      'ON_ERROR_STOP=1',
      '-tAc',
      sql,
    ],
    { env: pgEnv(), stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' },
  );
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`psql failed: ${err.trim()}`);
  return out.trim();
};

const TABLES = ['accounts', 'orders', 'blobs'] as const;

const fingerprint = async (database: string): Promise<Record<string, string>> => {
  const result: Record<string, string> = {};
  for (const table of TABLES) {
    result[table] = await psql(
      database,
      `SELECT count(*) || ' rows, md5 ' || md5(coalesce(string_agg(md5(t::text), '' ORDER BY id), '')) FROM "${table}" t`,
    );
  }
  return result;
};

let failures = 0;
const check = (name: string, passed: boolean, detail = ''): void => {
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}${detail === '' ? '' : `  ${detail}`}`);
  if (!passed) failures += 1;
};

const restore = async (
  database: string,
  secrets: string,
): Promise<{ code: number; text: string }> => {
  const child = Bun.spawn(
    ['bun', 'scripts/restore-backup.ts', '--prefix', prefix, '--target-url', urlOf(database)],
    {
      env: {
        ...pgEnv(),
        HOME: Bun.env['HOME'] ?? '',
        BACKUP_S3_ENDPOINT: target.endpointUrl,
        BACKUP_S3_REGION: target.region,
        BACKUP_S3_BUCKET: target.bucket,
        BACKUP_S3_ACCESS_KEY_ID: target.accessKeyId,
        BACKUP_S3_SECRET_ACCESS_KEY: target.secretAccessKey,
        SECRETS_ENCRYPTION_KEY: secrets,
        HUB_PG_BIN_DIR: pgBinDir(),
      },
      stdout: 'pipe',
      stderr: 'pipe',
      stdin: 'ignore',
    },
  );
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, text: `${out}${err}` };
};

const client = clientFor(target);
const roundTrip = async (): Promise<void> => {
  for (const name of [sourceName, restoredName, emptyName]) {
    await psql('postgres', `CREATE DATABASE ${name}`);
  }

  // 1. the source: foreign keys, a sequence default, text, and incompressible bytes
  await psql(
    sourceName,
    `CREATE TABLE accounts (id serial PRIMARY KEY, name text NOT NULL, bio text);
     CREATE TABLE orders (id serial PRIMARY KEY, account_id int NOT NULL REFERENCES accounts(id), total numeric(12,2), placed timestamptz DEFAULT now());
     CREATE TABLE blobs (id serial PRIMARY KEY, payload bytea NOT NULL);
     INSERT INTO accounts (name, bio) SELECT 'account ' || g, repeat('bio ' || md5(g::text), 3) FROM generate_series(1, 20000) g;
     INSERT INTO orders (account_id, total) SELECT 1 + (g % 20000), (g % 9973) / 7.0 FROM generate_series(1, 100000) g;
     INSERT INTO blobs (payload) SELECT decode(string_agg(md5(random()::text || g || s), ''), 'hex')
       FROM generate_series(1, ${megabytes * 10}) g, generate_series(1, 6554) s GROUP BY g;`,
  );
  const sourcePrint = await fingerprint(sourceName);
  console.log('source:', JSON.stringify(sourcePrint));

  // 2. the backup, with older objects in the bucket already
  const aged = (days: number): string =>
    newObjectKey(prefix, new Date(Date.now() - days * 86_400_000));
  const old = aged(20);
  const young = aged(3);
  const foreign = `${prefix}/notes-from-someone-else.txt`;
  for (const key of [old, young, foreign]) await client.file(key).write('placeholder');
  const keyring = keyringFrom(secretsKey);
  const startedAt = Date.now();
  const outcome = await backupToBucket({
    target,
    keyPrefix: prefix,
    retentionDays: 14,
    keyring,
    dump: runDump(pgDumpCommand(connectionTo(sourceName))),
    now: () => new Date(),
    partBytes: Number(Bun.env['ROUNDTRIP_PART_MIB'] ?? 5) * 1024 * 1024,
  });
  console.log(
    `backup: ${JSON.stringify(outcome)} in ${Date.now() - startedAt} ms, peak RSS ${Math.round(process.resourceUsage().maxRSS / 1024)} MiB`,
  );
  check('the backup run succeeded and the read-back passed', outcome.ok);
  if (!outcome.ok) return;
  const objects = (await listObjects(client, `${prefix}/`)).map((object) => object.key);
  check('retention deleted the old backup', !objects.includes(old));
  check(
    'retention kept the young backup, the stranger and the new one',
    objects.includes(young) && objects.includes(foreign) && objects.includes(outcome.objectKey),
  );
  const sealed = await client.file(outcome.objectKey).bytes();
  check(
    'the uploaded object is encrypted (no plaintext PGDMP header)',
    !Buffer.from(sealed.subarray(0, 64)).includes('PGDMP') &&
      Buffer.from(sealed.subarray(0, 7)).toString() === 'AIHUBBK',
  );
  console.log(`object: ${outcome.objectKey}, ${outcome.sizeBytes} bytes`);

  // 3. the restore into a scratch database
  const restored = await restore(restoredName, secretsKey);
  check(
    'restore-backup.ts exited 0',
    restored.code === 0,
    restored.code === 0 ? '' : restored.text,
  );
  const restoredPrint = await fingerprint(restoredName);
  console.log('restored:', JSON.stringify(restoredPrint));
  for (const table of TABLES) {
    check(
      `table ${table}: row count and content checksum match the source`,
      restoredPrint[table] === sourcePrint[table],
      restoredPrint[table],
    );
  }

  // 4. refusals
  const again = await restore(restoredName, secretsKey);
  check(
    'a restore into a non-empty database is refused',
    again.code === 1 && again.text.includes('refusing to restore over it'),
  );
  const wrong = await restore(emptyName, wrongKey);
  check(
    'a wrong key fails and restores nothing',
    wrong.code === 1 &&
      (await psql(
        emptyName,
        `SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace`,
      )) === '0',
    wrong.text.trim().split('\n').at(-1) ?? '',
  );
};

const connectionTo = (database: string): DumpConnection => {
  const url = new URL(urlOf(database));
  return {
    host: url.hostname,
    port: url.port === '' ? '5432' : url.port,
    user: decodeURIComponent(url.username),
    database,
    password: decodeURIComponent(url.password),
  };
};

try {
  await roundTrip();
} catch (error) {
  failures += 1;
  console.error('FAIL  the round trip threw:', error instanceof Error ? error.message : error);
} finally {
  for (const name of [sourceName, restoredName, emptyName]) {
    await psql('postgres', `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => undefined);
  }
  for (const object of await listObjects(client, `${prefix}/`).catch(() => [])) {
    await deleteObject(client, object.key).catch(() => undefined);
  }
}
console.log(failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
