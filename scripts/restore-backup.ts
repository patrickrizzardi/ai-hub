// cspell:words psqlrc
/*
 * Restores an AI Hub database backup from the S3-compatible bucket into a database you name.
 * Works on a fresh machine where the hub and its database are gone: by default it reads nothing from
 * the hub, only the bucket's details, the bucket's keys and SECRETS_ENCRYPTION_KEY, and it needs
 * only bun, this repository's server/modules/backup/ files and the PostgreSQL client programs
 * (pg_restore, psql) of major version 16 or newer. docs/backup.md has the step-by-step.
 *
 *   bun scripts/restore-backup.ts --list
 *   bun scripts/restore-backup.ts --target-url postgres://user:password@host:5432/hub_restored
 *   bun scripts/restore-backup.ts --target-url ... --object hub/hub-backup-2026-11-30-T-03-00-00Z-ab12cd34.dump.enc
 *   bun scripts/restore-backup.ts --use-hub-settings --target-url postgres://...   (the hub is running)
 *
 * --use-hub-settings reads the endpoint, region, bucket, prefix and the two sealed bucket keys from
 * the live hub database (the same POSTGRES_* variables the hub uses) and opens the keys with
 * SECRETS_ENCRYPTION_KEY, so a test restore while the hub is running needs only --target-url. It
 * needs `bun install` (it loads the hub's own settings code), and it refuses to be combined with
 * --endpoint, --region, --bucket or --prefix: the bucket's details come from one place or the other.
 * The BACKUP_S3_* variables are not read then.
 *
 * Settings, from flags or from the environment named here (a secret is only ever read from the
 * environment, so it never shows in `ps`):
 *   --endpoint      BACKUP_S3_ENDPOINT          https://nyc3.digitaloceanspaces.com
 *   --region        BACKUP_S3_REGION            nyc3
 *   --bucket        BACKUP_S3_BUCKET            the bucket's name
 *   --prefix        BACKUP_S3_PREFIX            the key prefix the hub was set to ('' for none)
 *                   BACKUP_S3_ACCESS_KEY_ID     the bucket's access key id
 *                   BACKUP_S3_SECRET_ACCESS_KEY the bucket's secret access key
 *                   SECRETS_ENCRYPTION_KEY      the hub's key, as in its .env; a backup sealed with
 *                                               an older key version needs SECRETS_ENCRYPTION_KEY_V<n>
 *   --target-url    BACKUP_RESTORE_TARGET_URL  the database to restore into, which must exist and be
 *                   empty. Its password goes to pg_restore through PGPASSWORD, not argv; to keep it
 *                   out of `ps` as well, put the whole URL in the environment variable
 *   --object        the object key to restore; default the newest backup under the prefix
 *   --list          print the backups in the bucket, oldest first, and exit
 *   --allow-non-empty  restore into a database that already holds tables (it will fail on
 *                   any that clash)
 *   --pg-bin-dir    HUB_PG_BIN_DIR  the directory of pg_restore and psql; default their place on
 *                   PATH (inside the hub's server container they are in /opt/hub-pg)
 *
 * It never restores over the live database by default: --target-url is required, and a target that
 * holds any table, view or sequence is refused. The restore is one transaction (pg_restore
 * --single-transaction --exit-on-error), so a failure, a wrong key or a damaged file leaves the
 * target as it was. Memory is bounded: the dump is downloaded, decrypted and fed to pg_restore one
 * chunk at a time, with no temp file; pg_restore runs one job.
 *
 * Exit 0: restored. Exit 1: refused or failed, with the reason on stderr.
 */
import { parseArgs } from 'node:util';
import { BackupCryptoError, decryptChunks } from '../server/modules/backup/crypto';
import {
  backupKeysOldestFirst,
  backupTimeOf,
  listPrefixOf,
} from '../server/modules/backup/objects';
import { clientFor, downloadStream, listObjects, sizeInBucket } from '../server/modules/backup/s3';
import type { S3Target } from '../server/modules/backup/s3';
import { errorText } from '../shared/utils/errorText';

class UsageError extends Error {}

const KEY_BYTES = 32;

const parsed = parseArgs({
  options: {
    endpoint: { type: 'string' },
    region: { type: 'string' },
    bucket: { type: 'string' },
    prefix: { type: 'string' },
    'use-hub-settings': { type: 'boolean', default: false },
    'target-url': { type: 'string' },
    object: { type: 'string' },
    list: { type: 'boolean', default: false },
    'allow-non-empty': { type: 'boolean', default: false },
    'pg-bin-dir': { type: 'string' },
  },
  allowPositionals: false,
});

const setting = (flag: string | undefined, variable: string, label: string): string => {
  const value = flag ?? Bun.env[variable];
  if (value === undefined || value === '') {
    throw new UsageError(`${label} is not set: pass it as a flag or set ${variable}`);
  }
  return value;
};

const secretFromEnv = (variable: string): string => {
  const value = Bun.env[variable];
  if (value === undefined || value === '') throw new UsageError(`${variable} is not set`);
  return value;
};

const keyFromEnv = (variable: string): Buffer => {
  const raw = secretFromEnv(variable);
  const key = Buffer.from(raw, 'base64url');
  if (key.length !== KEY_BYTES || key.toString('base64url') !== raw) {
    throw new UsageError(
      `${variable} is malformed: it must be 32 random bytes as base64url without padding (43 characters), as in the hub's .env`,
    );
  }
  return key;
};

// The key of a keyring version: SECRETS_ENCRYPTION_KEY is version 1 (the only version today),
// SECRETS_ENCRYPTION_KEY_V<n> is version n.
const keyOfVersion = (version: number): Buffer | undefined => {
  const variable = version === 1 ? 'SECRETS_ENCRYPTION_KEY' : `SECRETS_ENCRYPTION_KEY_V${version}`;
  return Bun.env[variable] === undefined || Bun.env[variable] === ''
    ? undefined
    : keyFromEnv(variable);
};

interface BucketSource {
  target: S3Target;
  keyPrefix: string;
}

const sourceFromEnvironment = (): BucketSource => ({
  target: {
    endpointUrl: setting(parsed.values.endpoint, 'BACKUP_S3_ENDPOINT', 'The endpoint'),
    region: setting(parsed.values.region, 'BACKUP_S3_REGION', 'The region'),
    bucket: setting(parsed.values.bucket, 'BACKUP_S3_BUCKET', 'The bucket'),
    accessKeyId: secretFromEnv('BACKUP_S3_ACCESS_KEY_ID'),
    secretAccessKey: secretFromEnv('BACKUP_S3_SECRET_ACCESS_KEY'),
  },
  keyPrefix: (parsed.values.prefix ?? Bun.env['BACKUP_S3_PREFIX'] ?? '').replace(/\/+$/, ''),
});

// The hub's stored settings, read through the hub's own code (settings.ts loadRunConfig), imported
// only here so the default path stays free of the hub's database layer.
const sourceFromHub = async (): Promise<BucketSource> => {
  for (const flag of ['endpoint', 'region', 'bucket', 'prefix'] as const) {
    if (parsed.values[flag] !== undefined) {
      throw new UsageError(
        `--use-hub-settings reads the bucket's details from the hub, so --${flag} cannot be given with it`,
      );
    }
  }
  const { sequelize } = await import('../server/database/models');
  const { loadRunConfig } = await import('../server/modules/backup/settings');
  try {
    const config = await loadRunConfig();
    if (config.target === null) {
      throw new UsageError(
        "The hub's backup settings are not complete (endpoint, region, bucket and both keys): set them on the Backups page, or restore with the BACKUP_S3_* variables",
      );
    }
    return { target: config.target, keyPrefix: config.keyPrefix };
  } catch (error) {
    if (error instanceof UsageError) throw error;
    throw new UsageError(
      `Could not read the backup settings from the hub database: ${errorText(error)}`,
    );
  } finally {
    await sequelize.close();
  }
};

const program = (name: string): string => {
  const directory = parsed.values['pg-bin-dir'] ?? Bun.env['HUB_PG_BIN_DIR'];
  return directory === undefined || directory === '' ? name : `${directory}/${name}`;
};

interface Database {
  host: string;
  port: string;
  user: string;
  name: string;
  password: string;
}

const databaseOf = (text: string): Database => {
  const url = URL.parse(text);
  if (url === null || (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:')) {
    throw new UsageError('--target-url must be a postgres://user:password@host:port/database URL');
  }
  const name = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (name === '' || url.username === '') {
    throw new UsageError('--target-url must name a user and a database');
  }
  return {
    host: url.hostname,
    port: url.port === '' ? '5432' : url.port,
    user: decodeURIComponent(url.username),
    name,
    password: decodeURIComponent(url.password),
  };
};

const connectionFlags = (database: Database): Array<string> => [
  `--host=${database.host}`,
  `--port=${database.port}`,
  `--username=${database.user}`,
  `--dbname=${database.name}`,
];

const clientEnv = (database: Database): Record<string, string> => ({
  PATH: Bun.env['PATH'] ?? '/usr/local/bin:/usr/bin:/bin',
  ...(Bun.env['LD_LIBRARY_PATH'] === undefined
    ? {}
    : { LD_LIBRARY_PATH: Bun.env['LD_LIBRARY_PATH'] }),
  PGPASSWORD: database.password,
});

// How many tables, views, materialized views, sequences and partitioned tables the database holds
// outside the system schemas.
const objectsIn = async (database: Database): Promise<number> => {
  const processHandle = Bun.spawn(
    [
      program('psql'),
      ...connectionFlags(database),
      '--no-psqlrc',
      '--tuples-only',
      '--no-align',
      '--command',
      `SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r', 'p', 'v', 'm', 'S')
          AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'`,
    ],
    { env: clientEnv(database), stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
  );
  const [out, err, code] = await Promise.all([
    new Response(processHandle.stdout).text(),
    new Response(processHandle.stderr).text(),
    processHandle.exited,
  ]);
  if (code !== 0) {
    throw new UsageError(
      `Could not connect to the target database ${database.name} on ${database.host}: ${err.trim()}\nCreate it first (createdb) and check --target-url.`,
    );
  }
  return Number(out.trim());
};

const backupKeys = async (
  client: ReturnType<typeof clientFor>,
  prefix: string,
): Promise<Array<{ key: string; size: number; madeAt: Date | null }>> => {
  const listed = await listObjects(client, listPrefixOf(prefix));
  const keys = backupKeysOldestFirst(
    prefix,
    listed.map((object) => object.key),
  );
  return keys.map((key) => ({
    key,
    size: listed.find((object) => object.key === key)?.size ?? 0,
    madeAt: backupTimeOf(prefix, key),
  }));
};

const restore = async (
  client: ReturnType<typeof clientFor>,
  key: string,
  database: Database,
): Promise<void> => {
  const objectSize = await sizeInBucket(client, key).catch(() => {
    throw new UsageError(`${key} is not in the bucket`);
  });
  console.log(
    `Restoring ${key} (${objectSize} bytes, encrypted) into ${database.name} on ${database.host}`,
  );
  const restoring = Bun.spawn(
    [
      program('pg_restore'),
      '--no-owner',
      '--exit-on-error',
      '--single-transaction',
      ...connectionFlags(database),
    ],
    { env: clientEnv(database), stdin: 'pipe', stdout: 'inherit', stderr: 'inherit' },
  );
  const { exited } = restoring;
  try {
    const plain = decryptChunks(downloadStream(client, key), { keyOfVersion });
    for await (const chunk of plain) {
      await restoring.stdin.write(chunk);
      await restoring.stdin.flush();
    }
    // the last chunk has been opened and verified: only now does pg_restore see the end of its input
    await restoring.stdin.end();
  } catch (error) {
    // a bad key, a changed or cut-short file, a failed download: pg_restore never sees a clean end,
    // so its single transaction is rolled back
    restoring.kill();
    await exited;
    throw error;
  }
  const code = await exited;
  if (code !== 0) {
    throw new UsageError(`pg_restore failed with exit code ${code}; the target was left as it was`);
  }
};

const main = async (): Promise<void> => {
  const source = parsed.values['use-hub-settings']
    ? await sourceFromHub()
    : sourceFromEnvironment();
  const client = clientFor(source.target);
  const backups = await backupKeys(client, source.keyPrefix);

  if (parsed.values.list) {
    if (backups.length === 0) console.log('No backups found under that prefix.');
    for (const backup of backups) {
      console.log(
        `${backup.madeAt?.toISOString() ?? '?'}  ${String(backup.size).padStart(14)} bytes  ${backup.key}`,
      );
    }
    return;
  }

  const database = databaseOf(
    setting(parsed.values['target-url'], 'BACKUP_RESTORE_TARGET_URL', 'The target database'),
  );
  const chosen = parsed.values.object ?? backups.at(-1)?.key;
  if (chosen === undefined) throw new UsageError('There is no backup under that prefix to restore');
  if (!parsed.values['allow-non-empty']) {
    const existing = await objectsIn(database);
    if (existing > 0) {
      throw new UsageError(
        `The target database ${database.name} already holds ${existing} table, view or sequence object(s); refusing to restore over it. Name an empty database, or pass --allow-non-empty.`,
      );
    }
  }
  await restore(client, chosen, database);
  console.log(`Restored ${chosen} into ${database.name}.`);
};

try {
  await main();
} catch (error) {
  if (error instanceof UsageError || error instanceof BackupCryptoError) {
    console.error(`restore-backup: ${error.message}`);
  } else {
    console.error('restore-backup: failed:', error instanceof Error ? error.message : error);
  }
  process.exit(1);
}
