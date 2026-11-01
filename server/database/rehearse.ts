import pg from 'pg';
import { loadStep } from '../migration-tests/step';
import { serverConfig, withAdmin } from './admin';
import { listMigrations } from './migration-list';
import {
  SCRATCH_PREFIX,
  assertDistinct,
  assertScratchName,
  compareCounts,
  isLeftover,
  scratchName,
} from './rehearsal-guards';
import type { DatabaseIdentity, LossReport, RowCounts } from './rehearsal-guards';

/*
 * The migration rehearsal's database side, run in the compose server service by
 * scripts/migrate-rehearse.sh (`bun run migrate:rehearse`), which takes the backup and restores it
 * with the postgres service's own pg_dump and pg_restore, since the server image carries neither.
 * Commands, in the order the script runs them:
 *
 *   plan               names the real database (POSTGRES_DB, as the models read it), its user, the
 *                      server it is on, and a fresh scratch name. Writes nothing.
 *   prepare <scratch>  drops the scratch databases earlier runs left (crashed before their own drop,
 *                      and connected to by nobody), then creates <scratch>, empty.
 *   run <scratch>      on <scratch>, holding the restored copy: records every table's row count and
 *                      every constraint and index, applies the migrations the real database has not
 *                      recorded through the repo's own runner (migrate.ts) pointed at <scratch>,
 *                      records again and reports. Exits 1 when a table lost rows that no applied
 *                      migration's step declared (Step.rowLoss), or when a migration failed.
 *   drop <scratch>     drops <scratch>.
 *
 * The real database is only ever read, on a connection Postgres itself holds read-only
 * (default_transaction_read_only), to learn its identity and its migration record. Every write goes
 * to a database whose name passes assertScratchName (the scratch prefix, never the real name),
 * checked before each write, and `run` refuses to migrate unless the scratch connection and the
 * models' connection both reached a database other than the real one (assertDistinct). Nothing
 * here rolls a migration back.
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

const withClient = async <T>(
  database: string,
  readOnly: boolean,
  work: (client: pg.Client) => Promise<T>,
): Promise<T> => {
  const client = await connect(database, readOnly);
  try {
    return await work(client);
  } finally {
    await client.end();
  }
};

// The database a connection reached, as DatabaseIdentity describes it.
const IDENTITY_SQL = `SELECT current_database() AS "name",
  (SELECT "oid"::int FROM "pg_database" WHERE "datname" = current_database()) AS "oid",
  (SELECT "system_identifier"::text FROM pg_control_system()) AS "systemId"`;

const identityOf = async (client: pg.Client): Promise<DatabaseIdentity> => {
  const { rows } = await client.query<DatabaseIdentity>(IDENTITY_SQL);
  const [row] = rows;
  if (row === undefined) throw new Error('The database did not say who it is');
  return row;
};

// The migrations a database has recorded, in no particular order; none when it has no record.
const recordedMigrations = async (client: pg.Client): Promise<Set<string>> => {
  const { rows: exists } = await client.query<{ found: boolean }>(
    `SELECT to_regclass('public."sequelizeMeta"') IS NOT NULL AS "found"`,
  );
  if (exists[0]?.found !== true) return new Set();
  const { rows } = await client.query<{ table: string }>('SELECT "table" FROM "sequelizeMeta"');
  return new Set(rows.map((row) => row.table));
};

interface Snapshot {
  counts: RowCounts;
  // "table constraint (type)" for every constraint, and whether Postgres has validated it
  constraints: Map<string, boolean>;
  // "table index" for every index, and whether it is valid
  indexes: Map<string, boolean>;
}

const snapshot = async (client: pg.Client): Promise<Snapshot> => {
  const { rows: tables } = await client.query<{ name: string }>(
    `SELECT "tablename" AS "name" FROM "pg_tables" WHERE "schemaname" = 'public' ORDER BY 1`,
  );
  const counts: Record<string, number> = {};
  for (const { name } of tables) {
    const { rows } = await client.query<{ n: number }>(
      `SELECT count(*)::int AS "n" FROM "public".${client.escapeIdentifier(name)}`,
    );
    counts[name] = rows[0]?.n ?? 0;
  }
  const { rows: constraints } = await client.query<{ key: string; valid: boolean }>(
    `SELECT c."conrelid"::regclass::text || ' ' || c."conname" || ' (' || c."contype"::text || ')' AS "key",
            c."convalidated" AS "valid"
     FROM "pg_constraint" AS c JOIN "pg_namespace" AS n ON n."oid" = c."connamespace"
     WHERE n."nspname" = 'public'`,
  );
  const { rows: indexes } = await client.query<{ key: string; valid: boolean }>(
    `SELECT i."indrelid"::regclass::text || ' ' || i."indexrelid"::regclass::text AS "key",
            i."indisvalid" AS "valid"
     FROM "pg_index" AS i JOIN "pg_class" AS c ON c."oid" = i."indexrelid"
       JOIN "pg_namespace" AS n ON n."oid" = c."relnamespace"
     WHERE n."nspname" = 'public'`,
  );
  return {
    counts,
    constraints: new Map(constraints.map((row) => [row.key, row.valid])),
    indexes: new Map(indexes.map((row) => [row.key, row.valid])),
  };
};

const plan = async (): Promise<void> => {
  const real = realName();
  const scratch = scratchName();
  assertScratchName(scratch, real);
  const identity = await withClient(real, true, identityOf);
  console.log(`REAL=${real}`);
  console.log(`USER=${serverConfig().user}`);
  console.log(`SYSTEM_ID=${identity.systemId}`);
  console.log(`SCRATCH=${scratch}`);
};

// The one DROP DATABASE in the rehearsal, behind the scratch-name guard.
const dropScratch = async (admin: pg.Client, scratch: string, real: string): Promise<void> => {
  assertScratchName(scratch, real);
  await admin.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(scratch)} WITH (FORCE)`);
};

// Drops every scratch database left over by an earlier run (isLeftover) that nobody is connected to,
// one at a time; returns their names.
const sweep = async (admin: pg.Client, real: string): Promise<Array<string>> => {
  const { rows } = await admin.query<{ datname: string }>(
    `SELECT "datname" FROM "pg_database" AS d
     WHERE starts_with("datname", $1)
       AND NOT EXISTS (SELECT 1 FROM "pg_stat_activity" AS a WHERE a."datname" = d."datname")
     ORDER BY 1`,
    [SCRATCH_PREFIX],
  );
  const dropped: Array<string> = [];
  for (const { datname } of rows.filter((row) => isLeftover(row.datname, real))) {
    await dropScratch(admin, datname, real);
    dropped.push(datname);
  }
  return dropped;
};

const prepare = async (scratch: string): Promise<void> => {
  const real = realName();
  assertScratchName(scratch, real);
  await withAdmin(async (admin) => {
    const swept = await sweep(admin, real);
    if (swept.length > 0) {
      console.log(
        `Dropped ${swept.length} scratch database(s) left by earlier runs: ${swept.join(', ')}`,
      );
    }
    assertScratchName(scratch, real);
    await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(scratch)}`);
  });
};

const drop = async (scratch: string): Promise<void> => {
  const real = realName();
  assertScratchName(scratch, real);
  await withAdmin(async (admin) => dropScratch(admin, scratch, real));
};

// Points the models, and with them the repo's migration runner, at the scratch database, checks
// they reached it, and runs migrate(). Returns the error a migration threw, if one did.
const migrateScratch = async (
  scratch: string,
  real: DatabaseIdentity,
): Promise<Error | undefined> => {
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
    return await migrate().then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error : new Error(String(error))),
    );
  } finally {
    await sequelize.close();
  }
};

// The tables the applied migrations' steps say they shrink on purpose, with the reasons.
const declaredLoss = async (applied: Array<string>): Promise<Record<string, string>> => {
  const declared: Record<string, string> = {};
  for (const name of applied) {
    for (const [table, reason] of Object.entries((await loadStep(name)).rowLoss ?? {})) {
      declared[table] = `${name}: ${reason}`;
    }
  }
  return declared;
};

const missingOrUnvalidated = (
  before: Map<string, boolean>,
  after: Map<string, boolean>,
): {
  missing: Array<string>;
  invalid: Array<string>;
} => ({
  missing: [...before.keys()].filter((key) => !after.has(key)).toSorted(),
  invalid: [...after.entries()]
    .filter(([, valid]) => !valid)
    .map(([key]) => key)
    .toSorted(),
});

const printReport = (
  { applied, failure }: { applied: Array<string>; failure: Error | undefined },
  loss: LossReport,
  structure: { before: Snapshot; after: Snapshot },
): void => {
  const list = (items: Array<string>): string => (items.length === 0 ? 'none' : items.join(', '));
  const change = ({
    table,
    before,
    after,
  }: {
    table: string;
    before: number;
    after: number;
  }): string => `${table} ${before} -> ${after}`;
  const constraints = missingOrUnvalidated(
    structure.before.constraints,
    structure.after.constraints,
  );
  const indexes = missingOrUnvalidated(structure.before.indexes, structure.after.indexes);
  console.log(`\nMigrations applied: ${list(applied)}`);
  if (failure !== undefined) console.log(`Migration FAILED: ${failure.message}`);
  console.log(
    `Rows lost: ${list(loss.lost.map((row) => `${change(row)}${row.reason === undefined ? ' (NOT DECLARED)' : ` (declared: ${row.reason})`}`))}`,
  );
  console.log(`Rows gained: ${list(loss.grew.map(change))}`);
  console.log(`Tables added: ${list(loss.added)}`);
  console.log(`Empty tables dropped: ${list(loss.dropped)}`);
  console.log(`Constraints gone: ${list(constraints.missing)}`);
  console.log(`Constraints not validated: ${list(constraints.invalid)}`);
  console.log(`Indexes gone: ${list(indexes.missing)}`);
  console.log(`Indexes not valid: ${list(indexes.invalid)}`);
};

const run = async (scratch: string): Promise<number> => {
  const realDb = realName();
  assertScratchName(scratch, realDb);
  const [real, realRecord] = await withClient(realDb, true, async (client) =>
    Promise.all([identityOf(client), recordedMigrations(client)]),
  );
  const scratchClient = await connect(scratch);
  try {
    assertDistinct(real, await identityOf(scratchClient));
    const copyRecord = await recordedMigrations(scratchClient);
    if ([...realRecord].toSorted().join() !== [...copyRecord].toSorted().join()) {
      throw new Error(
        'The copy does not hold the migration record the real database holds; rerun the rehearsal',
      );
    }
    const pending = (await listMigrations()).filter((name) => !realRecord.has(name));
    console.log(`Rehearsing on ${scratch}, a copy of ${realDb}`);
    console.log(`Pending migrations: ${pending.length === 0 ? 'none' : pending.join(', ')}`);
    const before = await snapshot(scratchClient);
    if (pending.length === 0) {
      console.log('\nNothing to rehearse: the real database already holds every migration.');
      return 0;
    }
    const failure = await migrateScratch(scratch, real);
    const recordAfter = await recordedMigrations(scratchClient);
    const applied = pending.filter((name) => recordAfter.has(name));
    const after = await snapshot(scratchClient);
    const loss = compareCounts(before.counts, after.counts, await declaredLoss(applied));
    printReport({ applied, failure }, loss, { before, after });
    const failed = failure !== undefined || loss.undeclared.length > 0;
    console.log(
      failed
        ? `\nREHEARSAL FAILED: ${failure === undefined ? `rows lost from ${loss.undeclared.join(', ')} with no migration declaring it` : 'a migration failed on the copy'}. Do not run bun run migrate on ${realDb}.`
        : `\nREHEARSAL PASSED: every pending migration applied to the copy with no row lost.`,
    );
    return failed ? 1 : 0;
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
  if (scratch === undefined) {
    throw new Error(`Usage: rehearse.ts plan | prepare|run|drop <scratch>`);
  }
  if (command === 'prepare') await prepare(scratch);
  else if (command === 'run') return run(scratch);
  else if (command === 'drop') await drop(scratch);
  else throw new Error(`Unknown command "${String(command)}"`);
  return 0;
};

if (import.meta.main) {
  process.exitCode = await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    return 2;
  });
}
