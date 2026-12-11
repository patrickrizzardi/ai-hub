import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type pg from 'pg';
import { withAdmin } from '../database/admin';
import { MIGRATIONS_DIR } from '../database/migration-list';

/*
 * The migrated template database every test file's scratch database is copied from.
 *
 * Running the migrations costs about two seconds, which the suite's 1 second limit on setup hooks
 * cannot hold, so it is paid once per set of migrations instead: ensureTemplate (run by the bun
 * test preload, server/test/preload.ts, before any file's hooks start) builds
 * `hub_template_<hash of the migration files>` if the Postgres server does not hold it yet, and
 * every file then makes its own database with CREATE DATABASE ... TEMPLATE, a file copy.
 *
 * - Built once across processes: `bun test --parallel` runs every file in its own process, and each
 *   process calls ensureTemplate. They queue on a session advisory lock; the first builds, the rest
 *   find the template there and return.
 * - Complete or absent: the build runs under another name and is renamed into place as its last
 *   step, so a template that exists is a finished one, and a build that died leaves only a
 *   `hub_template_build_*` leftover that the next build drops.
 * - Never stale: the name carries a hash of the migration files' names and contents, so a changed
 *   migration is a new name, and the old template is dropped once the new one stands.
 * - Never in use: the migrations run in a child process (build-template.ts) that closes its
 *   connections before the rename, and no test connects to the template, which is what Postgres
 *   needs to copy from it.
 *
 * A scratch database is not dropped when its file ends, unless the server runs with fsync off
 * (dropScratchOnThrowawayServer: the services' Postgres, 5 ms a drop on its tmpfs): DROP DATABASE
 * forces a checkpoint, which took 0.7 to 0.9 s with the suite's files finishing together (the 1
 * second limit's whole budget). A file closes its connections and leaves the database; sweepScratch, run by the preload at the
 * start of a later run, drops the ones that are old enough that no run can still own them. Up to one
 * run's scratch databases therefore stand on the compose Postgres between runs.
 */

const TEMPLATE_PREFIX = 'hub_template_';
const BUILD_PREFIX = 'hub_template_build_';
// the key of the session lock the builders queue on; any constant no other lock uses
const BUILD_LOCK_KEY = 7_204_001;
const SWEEP_LOCK_KEY = 7_204_002;

const SCRATCH_PREFIX = 'hub_test_';
// a scratch database older than this belongs to no live file: the suite runs in well under a minute
const SCRATCH_MAX_AGE_MS = 10 * 60 * 1000;

// Set by the suite runner (run-suite.ts) for the run it starts; every process of the run inherits it.
const RUN_ID_ENV = 'HUB_TEST_RUN_ID';
const RUN_ID_LENGTH = 8;
const RUN_ID = /^[0-9a-f]{8}$/;

// The run's id, or null for a file run alone with `bun test <file>`, whose databases only the age
// sweep drops.
const runIdOf = (): string | null => {
  const runId = Bun.env[RUN_ID_ENV];
  if (runId === undefined || runId === '') return null;
  if (!RUN_ID.test(runId)) throw new Error(`${RUN_ID_ENV} is not a run id: ${runId}`);
  return runId;
};

// `hub_test_<creation time in ms, base 36>_<32 hex>`: the age is in the name, since Postgres keeps
// no creation time. Under the suite runner the first 8 of the 32 hex are the run's id, which is what
// dropRun finds this run's databases by, without touching another run's on the same Postgres. The
// whole name stays 50 characters: Postgres cuts an identifier at 63, and tests add a suffix.
export const scratchName = (): string => {
  const random = crypto.randomUUID().replaceAll('-', '');
  const unique = `${runIdOf() ?? ''}${random}`.slice(0, 32);
  return `${SCRATCH_PREFIX}${Date.now().toString(36)}_${unique}`;
};

// A scratch name, or one a test made from one by adding `_` and more (a scratch role's second
// database): exactly the shape scratchName writes, so the sweep never takes another database for
// one, whatever `_` or `"` it holds.
const SCRATCH_NAME = /^hub_test_[0-9a-z]+_[0-9a-f]{32}(?:_[a-z0-9_]+)?$/;

export const isScratchName = (name: string): boolean => SCRATCH_NAME.test(name);

// An identifier quoted for a statement, whatever it holds.
const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`;

// The age a scratch name carries, in ms, or null for a name that is not one.
const ageOf = (name: string): number | null => {
  if (!isScratchName(name)) return null;
  const created = Number.parseInt(name.slice(SCRATCH_PREFIX.length).split('_')[0] ?? '', 36);
  return Number.isNaN(created) ? null : Date.now() - created;
};

// Copies the template into a scratch database for this process and points the models at it: they
// read POSTGRES_DB and the pool size once, at import, so this runs before they load. Every test
// file is its own process with its own pool, about 25 at a time against one Postgres, so each pool
// stays small and holds no idle connection.
export const prepareScratch = async (template: string): Promise<string> => {
  const name = scratchName();
  await withAdmin(async (client) => {
    await client.query(`CREATE DATABASE "${name}" TEMPLATE "${template}"`);
  });
  Bun.env['POSTGRES_DB'] = name;
  Bun.env['DB_POOL_MAX'] = '3';
  Bun.env['DB_POOL_MIN'] = '0';
  return name;
};

export const migrationsHash = async (): Promise<string> => {
  const hash = createHash('sha256');
  for (const file of (await readdir(MIGRATIONS_DIR)).sort()) {
    hash.update(file);
    hash.update(await Bun.file(join(MIGRATIONS_DIR, file)).bytes());
  }
  return hash.digest('hex').slice(0, 16);
};

export const templateName = async (): Promise<string> =>
  `${TEMPLATE_PREFIX}${await migrationsHash()}`;

const exists = async (client: pg.Client, name: string): Promise<boolean> => {
  const { rowCount } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  return rowCount === 1;
};

const runBuild = async (buildName: string): Promise<void> => {
  const child = Bun.spawn(['bun', join(import.meta.dir, 'build-template.ts'), buildName], {
    stdout: 'ignore',
    stderr: 'pipe',
    env: { ...Bun.env },
  });
  const [stderr, exitCode] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  if (exitCode !== 0) throw new Error(`Building the template database failed:\n${stderr}`);
};

// Other sets of migrations' templates and build leftovers; a database still in use is left for the
// next build (55006, object_in_use), anything else is a real failure.
const dropOthers = async (client: pg.Client, keep: string): Promise<void> => {
  const { rows } = await client.query<{ datname: string }>(
    'SELECT datname FROM pg_database WHERE datname LIKE $1 AND datname <> $2',
    [`${TEMPLATE_PREFIX}%`, keep],
  );
  for (const { datname } of rows) {
    try {
      await client.query(`DROP DATABASE IF EXISTS "${datname}"`);
    } catch (error) {
      if ((error as { code?: string }).code !== '55006') throw error;
    }
  }
};

export const ensureTemplate = async (): Promise<string> => {
  const name = await templateName();
  return withAdmin(async (client) => {
    if (await exists(client, name)) return name;
    await client.query('SELECT pg_advisory_lock($1)', [BUILD_LOCK_KEY]);
    try {
      // another process may have finished the build while this one queued
      if (await exists(client, name)) return name;
      const buildName = `${BUILD_PREFIX}${name.slice(TEMPLATE_PREFIX.length)}`;
      await client.query(`DROP DATABASE IF EXISTS "${buildName}" WITH (FORCE)`);
      await client.query(`CREATE DATABASE "${buildName}"`);
      await runBuild(buildName);
      await client.query(`ALTER DATABASE "${buildName}" RENAME TO "${name}"`);
      await dropOthers(client, name);
      return name;
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [BUILD_LOCK_KEY]);
    }
  });
};

export const newRunId = (): string =>
  crypto.randomUUID().replaceAll('-', '').slice(0, RUN_ID_LENGTH);

// The scratch names of the run `runId` in a catalog: the fourth `_` part of
// `hub_test_<time>_<32 hex>` is the hex, whose first characters are the id. One selection for the
// databases and the roles, so they cannot disagree about what belongs to a run.
const namesOfRun = async (
  client: pg.Client,
  catalog: { table: 'pg_database'; column: 'datname' } | { table: 'pg_roles'; column: 'rolname' },
  runId: string,
): Promise<Array<string>> => {
  const { rows } = await client.query<{ name: string }>(
    `SELECT ${catalog.column}::text AS name FROM ${catalog.table} WHERE starts_with(${catalog.column}, $1) AND left(split_part(${catalog.column}::text, '_', 4), $2) = $3`,
    [SCRATCH_PREFIX, RUN_ID_LENGTH, runId],
  );
  return rows.map(({ name }) => name).filter((name) => isScratchName(name));
};

export const dropScratchWhereFsyncOff = async (
  client: Pick<pg.Client, 'query'>,
  name: string,
): Promise<void> => {
  if (!isScratchName(name)) return;
  const { rows } = await client.query<{ fsync: string }>('SHOW fsync');
  if (rows[0]?.fsync !== 'off') return;
  await client.query(`DROP DATABASE IF EXISTS ${quoted(name)} WITH (FORCE)`);
};

export const dropScratchOnThrowawayServer = async (): Promise<void> => {
  const name = Bun.env['POSTGRES_DB'];
  if (name === undefined) return;
  await withAdmin(async (client) => dropScratchWhereFsyncOff(client, name));
};

// Drops every scratch database and role the run `runId` made, at the end of the run, when no file
// of it is left to hold one: the checkpoint each DROP DATABASE forces is paid here, once the run's
// files are done, instead of inside a hook. FORCE, as a file killed mid-run leaves its connection
// open. Roles go after the databases they own. Returns how many databases it dropped.
export const dropRun = async (runId: string): Promise<number> => {
  if (!RUN_ID.test(runId)) throw new Error(`Not a run id: ${runId}`);
  return withAdmin(async (client) => {
    const databases = await namesOfRun(client, { table: 'pg_database', column: 'datname' }, runId);
    for (const name of databases) {
      await client.query(`DROP DATABASE IF EXISTS ${quoted(name)} WITH (FORCE)`);
    }
    const roles = await namesOfRun(client, { table: 'pg_roles', column: 'rolname' }, runId);
    for (const name of roles) await client.query(`DROP ROLE IF EXISTS ${quoted(name)}`);
    return databases.length;
  });
};

// Drops the scratch databases and roles of earlier runs. One process per sweep takes the lock; the rest skip.
// A database still connected is left (no FORCE), as is one of an unreadable name or a young one.
export const sweepScratch = async (): Promise<void> => {
  await withAdmin(async (client) => {
    const { rows: lock } = await client.query<{ got: boolean }>(
      'SELECT pg_try_advisory_lock($1) AS got',
      [SWEEP_LOCK_KEY],
    );
    if (lock[0]?.got !== true) return;
    try {
      // starts_with, not LIKE, whose `_` matches any character; isScratchName then checks the rest
      const { rows } = await client.query<{ datname: string }>(
        'SELECT datname FROM pg_database WHERE starts_with(datname, $1)',
        [SCRATCH_PREFIX],
      );
      for (const { datname } of rows) {
        const age = ageOf(datname);
        if (age === null || age < SCRATCH_MAX_AGE_MS) continue;
        try {
          await client.query(`DROP DATABASE IF EXISTS ${quoted(datname)}`);
        } catch (error) {
          if ((error as { code?: string }).code !== '55006') throw error;
        }
      }
      // and the roles a test of the services' Postgres provisioning made with a scratch name
      // (services-provision.test.ts); one that still owns a database left above stays for the next
      // sweep (2BP01, dependent_objects_still_exist)
      const { rows: roles } = await client.query<{ rolname: string }>(
        'SELECT rolname FROM pg_roles WHERE starts_with(rolname, $1)',
        [SCRATCH_PREFIX],
      );
      for (const { rolname } of roles) {
        const age = ageOf(rolname);
        if (age === null || age < SCRATCH_MAX_AGE_MS) continue;
        try {
          await client.query(`DROP ROLE IF EXISTS ${quoted(rolname)}`);
        } catch (error) {
          if ((error as { code?: string }).code !== '2BP01') throw error;
        }
      }
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [SWEEP_LOCK_KEY]);
    }
  });
};
