// First, before anything else loads: marks this process as a rehearsal, so the rollback runner
// refuses to load or run in it (rehearsal-guards.ts, REHEARSAL_MARKER).
import './rehearsal-start';
import pg from 'pg';
import { loadStep } from '../migration-tests/step';
import type { Step } from '../migration-tests/step';
import { serverConfig, withAdmin } from './admin';
import { listMigrations } from './migration-list';
import {
  SCRATCH_PREFIX,
  assertDistinct,
  assertScratchName,
  isDatabaseError,
  pendingMigrations,
  redactError,
  scratchName,
  sweepStatus,
} from './rehearsal-guards';
import type { DatabaseIdentity } from './rehearsal-guards';
import {
  capture,
  compareRows,
  countRows,
  dropRows,
  prepareSession,
  queryOn,
} from './rehearsal-snapshot';
import type { Capture, Query } from './rehearsal-snapshot';
import { judge } from './rehearsal-verdict';
import type { RowsDiff, Structure, Verdict } from './rehearsal-verdict';

/*
 * The migration rehearsal's database side, run in the compose server service by
 * scripts/migrate-rehearse.sh (`bun run migrate:rehearse`), which takes the backup and restores it
 * with the postgres service's own pg_dump and pg_restore, since the server image carries neither.
 * Commands, in the order the script runs them:
 *
 *   plan               names the real database (POSTGRES_DB, as the models read it), its user and
 *                      the server it is on. Writes nothing. Exits 2 when the real database records a
 *                      migration this checkout has no file for.
 *   name               a fresh scratch name, its time the time it is asked for. The script asks once
 *                      the backup is done, so a long dump cannot make the scratch look old to a sweep.
 *   prepare <scratch>  drops the scratch databases earlier runs left (a readable time in the name
 *                      more than an hour old, and connected to by nobody; a prefixed name with no
 *                      readable time is reported and left alone), then creates <scratch>, empty.
 *   run <scratch>      on <scratch>, holding the restored copy: applies the migrations the real
 *                      database has not recorded through the repo's own runner (migrate.ts) pointed
 *                      at <scratch>, ONE AT A TIME, snapshotting the copy before the first and after
 *                      each (rehearsal-snapshot.ts says what a snapshot holds), and judges each
 *                      migration against its own step's declarations (rehearsal-verdict.ts). Exits 1
 *                      when any migration made a change its step does not declare, or failed; 2 when
 *                      the real database is ahead of this checkout. A failed migration is printed by
 *                      its SQLSTATE and its message with every quoted value removed (redactError),
 *                      never the raw error, which can carry a cell of the real data.
 *   drop <scratch>     drops <scratch>.
 *
 * The real database is only ever read, and only with fixed SELECTs (its identity and its migration
 * record): every statement sent to it runs inside one transaction opened READ ONLY before its first
 * query (withRealDatabase), which nothing here commits or switches to read-write. What that enforces
 * is that a statement inside it that writes (to a table, a sequence, the schema) errors. It does not
 * stop COPY ... TO PROGRAM, advisory locks, or any other side effect a privileged user can cause
 * without writing, and it is not a permission, so it does nothing about another client of the same
 * user.
 *
 * Every write goes to a database whose name passes assertScratchName (the scratch prefix, never the
 * real name), checked before each write, and `run` refuses to migrate unless the scratch connection
 * and the models' connection both reached a database other than the real one (assertDistinct).
 * Nothing here rolls a migration back, and the rollback runner refuses to load in this process.
 */

const realName = (): string => Bun.env['POSTGRES_DB'] ?? 'hub';

const connect = async (database: string, readOnly = false): Promise<pg.Client> => {
  const client = new pg.Client({
    ...serverConfig(),
    database,
    ...(readOnly ? { options: '-c default_transaction_read_only=on' } : {}),
  });
  await client.connect();
  return client;
};

// Runs `work` on the real database inside one READ ONLY transaction, rolled back at the end.
const withRealDatabase = async <T>(
  database: string,
  work: (query: Query) => Promise<T>,
): Promise<T> => {
  const client = await connect(database, true);
  try {
    await client.query('BEGIN TRANSACTION READ ONLY');
    try {
      return await work(queryOn(client));
    } finally {
      await client.query('ROLLBACK');
    }
  } finally {
    await client.end();
  }
};

// The database a connection reached, as DatabaseIdentity describes it.
const IDENTITY_SQL = `SELECT current_database() AS "name",
  (SELECT "oid"::int FROM "pg_database" WHERE "datname" = current_database()) AS "oid",
  (SELECT "system_identifier"::text FROM pg_control_system()) AS "systemId"`;

const identityOf = async (query: Query): Promise<DatabaseIdentity> => {
  const [row] = await query<DatabaseIdentity>(IDENTITY_SQL);
  if (row === undefined) throw new Error('The database did not say who it is');
  return row;
};

// The migrations a database has recorded, in no particular order; none when it has no record.
const recordedMigrations = async (query: Query): Promise<Set<string>> => {
  const [exists] = await query<{ found: boolean }>(
    `SELECT to_regclass('public."sequelizeMeta"') IS NOT NULL AS "found"`,
  );
  if (exists?.found !== true) return new Set();
  const rows = await query<{ table: string }>('SELECT "table" FROM "sequelizeMeta"');
  return new Set(rows.map((row) => row.table));
};

// The pending migrations of `real`, refusing (exit 2) when it records one this checkout lacks.
const pendingOf = async (real: string, recorded: Set<string>): Promise<Array<string>> => {
  const { pending, ahead } = pendingMigrations(await listMigrations(), recorded);
  if (ahead.length > 0) {
    throw new Error(
      `REHEARSAL FAILED: the database is ahead of this checkout. ${real} records ${ahead.join(', ')}, which this checkout has no migration file for (a newer checkout migrated it, or a migration was renamed). Rehearse from the checkout that matches it.`,
    );
  }
  return pending;
};

const plan = async (): Promise<void> => {
  const real = realName();
  const [identity, recorded] = await withRealDatabase(
    real,
    async (query) => [await identityOf(query), await recordedMigrations(query)] as const,
  );
  await pendingOf(real, recorded);
  console.log(`REAL=${real}`);
  console.log(`USER=${serverConfig().user}`);
  console.log(`SYSTEM_ID=${identity.systemId}`);
};

const mintName = (): void => {
  const scratch = scratchName();
  assertScratchName(scratch, realName());
  console.log(`SCRATCH=${scratch}`);
};

const dropScratch = async (
  admin: pg.Client,
  scratch: string,
  real: string,
  { force }: { force: boolean },
): Promise<void> => {
  assertScratchName(scratch, real);
  await admin.query(
    `DROP DATABASE IF EXISTS ${admin.escapeIdentifier(scratch)}${force ? ' WITH (FORCE)' : ''}`,
  );
};

/*
 * Drops the scratch databases earlier runs left: a readable time more than an hour old
 * (sweepStatus) and nobody connected. The drop is not forced, so a connection that arrives after
 * the check makes it fail instead of being cut. Reports what it dropped, and what it left alone
 * because its name carries no readable time.
 */
const sweep = async (admin: pg.Client, real: string): Promise<void> => {
  const { rows } = await admin.query<{ datname: string; connections: number }>(
    `SELECT d."datname",
       (SELECT count(*)::int FROM "pg_stat_activity" AS a WHERE a."datname" = d."datname") AS "connections"
     FROM "pg_database" AS d WHERE starts_with(d."datname", $1) ORDER BY 1`,
    [SCRATCH_PREFIX],
  );
  const now = new Date();
  for (const { datname, connections } of rows) {
    const status = sweepStatus(datname, real, now);
    if (status === 'unreadable') {
      console.log(`Left alone: ${datname} carries the scratch prefix but no readable time`);
    } else if (status === 'leftover' && connections === 0) {
      try {
        await dropScratch(admin, datname, real, { force: false });
        console.log(`Dropped ${datname}, left by an earlier run`);
      } catch (error) {
        console.log(
          `Could not drop ${datname}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
};

const prepare = async (scratch: string): Promise<void> => {
  const real = realName();
  assertScratchName(scratch, real);
  await withAdmin(async (admin) => {
    await sweep(admin, real);
    assertScratchName(scratch, real);
    await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(scratch)}`);
  });
};

const drop = async (scratch: string): Promise<void> => {
  const real = realName();
  assertScratchName(scratch, real);
  await withAdmin(async (admin) => dropScratch(admin, scratch, real, { force: true }));
};

const asError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error));

// Points the models, and with them the repo's migration runner, at the scratch database, checks
// they reached it, and hands `work` a function that applies the pending migrations up to and
// including the one named, returning the error a migration threw, if one did.
const withScratchModels = async <T>(
  scratch: string,
  real: DatabaseIdentity,
  work: (applyThrough: (name: string) => Promise<Error | undefined>) => Promise<T>,
): Promise<T> => {
  assertScratchName(scratch, real.name);
  Bun.env['POSTGRES_DB'] = scratch;
  Bun.env['DB_POOL_MAX'] = '2';
  Bun.env['DB_POOL_MIN'] = '0';
  const { sequelize } = await import('./models');
  try {
    if (sequelize.getDatabaseName() !== scratch) {
      throw new Error(`The models were already connected to "${sequelize.getDatabaseName()}"`);
    }
    const [rows] = await sequelize.query(IDENTITY_SQL);
    const [models] = rows as Array<DatabaseIdentity>;
    if (models?.name !== scratch) throw new Error('The models did not reach the scratch database');
    assertDistinct(real, models);
    const { migrate } = await import('./migrate');
    return await work(async (name) => migrate({ through: name }).then(() => undefined, asError));
  } finally {
    await sequelize.close();
  }
};

interface Judged {
  migration: string;
  verdict: Verdict;
  rows: RowsDiff;
}

const list = (items: Array<string>): string =>
  items.length === 0 ? ' none' : items.map((item) => `\n    ${item}`).join('');

const printJudged = ({ migration, verdict }: Judged): void => {
  console.log(`\n${migration}`);
  console.log(`  Not declared (fails):${list(verdict.failures)}`);
  console.log(`  Declared and accepted:${list(verdict.accepted)}`);
  console.log(`  Reported:${list(verdict.notes)}`);
};

// Row counts of every table before the first migration and after the last.
const printCounts = (
  first: RowsDiff | undefined,
  last: Structure,
  counts: Map<string, number>,
): void => {
  const tables = [
    ...new Set([...Object.keys(first ?? {}), ...Object.keys(last.tables)]),
  ].toSorted();
  const line = tables.map((table) => {
    const was = first?.[table]?.before;
    return `${table} ${was ?? '-'} -> ${table in last.tables ? (counts.get(table) ?? 0) : '-'}`;
  });
  console.log(`\nRows before the first migration and after the last:${list(line)}`);
};

const run = async (scratch: string): Promise<number> => {
  const realDb = realName();
  assertScratchName(scratch, realDb);
  const [real, realRecord] = await withRealDatabase(
    realDb,
    async (query) => [await identityOf(query), await recordedMigrations(query)] as const,
  );
  const pending = await pendingOf(realDb, realRecord);
  const scratchClient = await connect(scratch);
  try {
    const query = queryOn(scratchClient);
    assertDistinct(real, await identityOf(query));
    const copyRecord = await recordedMigrations(query);
    if ([...realRecord].toSorted().join() !== [...copyRecord].toSorted().join()) {
      throw new Error(
        'The copy does not hold the migration record the real database holds; rerun the rehearsal',
      );
    }
    console.log(`Rehearsing on ${scratch}, a copy of ${realDb}`);
    console.log(`Pending migrations: ${pending.length === 0 ? 'none' : pending.join(', ')}`);
    if (pending.length === 0) {
      console.log('\nNothing to rehearse: the real database already holds every migration.');
      return 0;
    }
    // every step loads before anything is applied, so a missing one stops the run untouched
    const steps = new Map<string, Step>();
    for (const name of pending) steps.set(name, await loadStep(name));

    await prepareSession(query);
    let before: Capture = await capture(query, 'rehearsal_rows_0', null);
    const judged: Array<Judged> = [];
    const failed = await withScratchModels(scratch, real, async (applyThrough) => {
      for (const [index, migration] of pending.entries()) {
        const error = await applyThrough(migration);
        if (error === undefined && !(await recordedMigrations(query)).has(migration)) {
          return { migration, error: new Error('the runner returned without recording it') };
        }
        if (error !== undefined) return { migration, error };
        const after = await capture(query, `rehearsal_rows_${index + 1}`, before);
        const rows = await compareRows(query, before, after);
        await dropRows(query, before);
        judged.push({
          migration,
          verdict: judge(before.structure, after.structure, rows, steps.get(migration) ?? {}),
          rows,
        });
        before = after;
      }
      return undefined;
    });

    for (const entry of judged) printJudged(entry);
    printCounts(judged[0]?.rows, before.structure, await countRows(query, before));

    const failures = judged.flatMap(({ migration, verdict }) =>
      verdict.failures.map((failure) => `${migration}: ${failure}`),
    );
    const accepted = judged.flatMap(({ migration, verdict }) =>
      verdict.accepted.map((change) => `${migration}: ${change}`),
    );
    if (failed !== undefined) {
      console.log(
        `\nREHEARSAL FAILED: migration ${failed.migration} failed on the copy (${redactError(failed.error)}). Do not run bun run migrate on ${realDb}.`,
      );
      return 1;
    }
    if (failures.length > 0) {
      console.log(
        `\nREHEARSAL FAILED: ${failures.length} change(s) that differ from what the migration's own step declares:${list(failures)}\nDo not run bun run migrate on ${realDb}.`,
      );
      return 1;
    }
    // tables that held rows whose values were not compared (their step declares it), named so the
    // summary never claims a value unchanged that was never looked at
    const notCompared = judged.flatMap(({ migration, rows }) =>
      Object.entries(rows)
        .filter(([, change]) => !change.compared && change.before > 0)
        .map(([table]) => `${migration}: ${table}`),
    );
    console.log(
      accepted.length === 0 && notCompared.length === 0
        ? '\nREHEARSAL PASSED: every pending migration applied to the copy; no row was lost and no existing table, column, default, key, value, sequence, constraint, index, trigger or function changed.'
        : `\nREHEARSAL PASSED: every pending migration applied to the copy, and every change it made to existing rows and schema is one its step declares:${list(accepted)}`,
    );
    if (notCompared.length > 0) {
      console.log(
        `The values of these tables were NOT compared, only their row counts (no key to match their rows on before and after):${list(notCompared)}`,
      );
    }
    return 0;
  } finally {
    await scratchClient.end();
  }
};

const main = async (): Promise<number> => {
  const [command, scratch] = Bun.argv.slice(2);
  if (command === 'plan') {
    await plan();
    return 0;
  }
  if (command === 'name') {
    mintName();
    return 0;
  }
  if (scratch === undefined) {
    throw new Error(`Usage: rehearse.ts plan | name | prepare|run|drop <scratch>`);
  }
  if (command === 'prepare') await prepare(scratch);
  else if (command === 'run') return run(scratch);
  else if (command === 'drop') await drop(scratch);
  else throw new Error(`Unknown command "${String(command)}"`);
  return 0;
};

if (import.meta.main) {
  process.exitCode = await main().catch((error: unknown) => {
    // an error the database raised can quote a value of the data; one of this file's own cannot
    if (isDatabaseError(error)) console.error(redactError(error));
    else console.error(error instanceof Error ? error.message : error);
    return 2;
  });
}
