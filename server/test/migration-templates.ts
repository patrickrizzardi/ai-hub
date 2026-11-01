import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';
import { Sequelize } from 'sequelize';
import { MIGRATIONS_DIR, listMigrations } from '../database/migration-list';

/*
 * Template databases for the migration tests, so a migration test's setup is one database clone
 * instead of a build of every migration before its own.
 *
 * A migration test needs the schema just before its target migration (every migration ordered
 * before it applied, each in its own transaction, nothing recorded in sequelizeMeta: the loop each
 * of those tests used to run itself). This module keeps one template per such boundary, and
 * harness.ts's startMigrationDatabase clones it with CREATE DATABASE ... TEMPLATE: tens of
 * milliseconds on an idle server, where the chain costs over a second.
 *
 * Why the pieces are shaped this way:
 *  - Built before the test processes start. `bun run test` runs this file first, and it builds the
 *    boundary of every startMigrationDatabase call in server/test (read from the source: a string
 *    literal, or a const of the same file). The chain cannot be built inside a test's beforeAll:
 *    whichever test got there first would pay the whole chain against the 1 s hook limit. A
 *    boundary no call names (or a run of one file with bare `bun test`) is built on demand by the
 *    harness, which runs this file for it.
 *  - One builder at a time. The build holds a Postgres advisory lock for its whole length, on a
 *    connection that releases it if the process dies, so two runs or two on-demand builds never
 *    build the same template twice or race each other's cleanup.
 *  - Never a half-built template. Each template is built under a work name (hub_tpl_work_<n>) and
 *    renamed to its final name only once every migration in it has committed, and it is marked a
 *    template that refuses connections first, so nothing can change it after. A name that exists
 *    is a finished template; a work database left by a crash is dropped by the next build.
 *  - Named by content. A template's name carries a hash of this file and of every migration file it
 *    holds, in order. Editing or adding a migration changes the names of the boundaries above it
 *    only, so those are rebuilt (from the nearest template below them, not from empty) and every
 *    other one is reused, across runs as well as within one. Every template whose name no longer
 *    matches the files is dropped at the start of the next build, so what stays on the server is
 *    at most one template per migration, never one per run.
 *  - Built from the nearest template below. Each boundary starts as a clone of the highest finished
 *    template under it, so a cold build applies the chain once in total, not once per boundary.
 *  - A checkpoint after a build. A new template's pages are dirty, and the forced checkpoint every
 *    DROP DATABASE in the suite waits on would otherwise have to write and fsync them all.
 *  - The models' own connection is closed before any migration runs. Migrations import the models'
 *    sequelize and pass it the transaction they are given, which here belongs to a connection to
 *    the work database; a statement that forgot its transaction then fails loudly instead of
 *    landing in another database.
 *
 * Clones (hub_clone_<uuid>) are dropped by the test that made them, without it waiting for the
 * drop to finish. Every DROP DATABASE waits on a forced checkpoint, which flushes to disk every
 * file the suite's forty-odd live databases have touched: over a second mid-suite, past the 1 s
 * limit of the afterAll that runs it. Leaving the clones for a later sweep is worse: each live
 * clone adds its few hundred files to every checkpoint the rest of the suite waits on (it doubled
 * the run's wall clock), while a dropped one's pending writes are discarded. So stop() hands Postgres the DROP and returns; the
 * drop finishes on the server whether or not the test process is still there. A drop that never
 * reached the server (the process killed first) leaves its clone for the start of the next
 * `bun run test`, which drops every clone nobody is connected to. A clone is made under a shared
 * advisory lock that the test holds until its models have connected, and that sweep takes the
 * lock exclusively, so a second run starting meanwhile cannot drop a clone a test is about to use.
 */

const TEMPLATE_PREFIX = 'hub_tpl_';
const WORK_PREFIX = 'hub_tpl_work_';
const CLONE_PREFIX = 'hub_clone_';
// arbitrary constants, distinct from each other and from the migration lock in migration-utils.ts
const BUILD_LOCK_KEY = 727_275;
const CLONE_LOCK_KEY = 727_276;

const postgresConfig = (): {
  host: string;
  port: number;
  user: string;
  password: string;
} => {
  const password = Bun.env['POSTGRES_PASSWORD'];
  if (password === undefined || password === '') throw new Error('POSTGRES_PASSWORD is not set');
  return {
    host: Bun.env['POSTGRES_HOST'] ?? 'postgres',
    port: Number(Bun.env['POSTGRES_PORT'] ?? 5432),
    user: Bun.env['POSTGRES_USER'] ?? 'admin',
    password,
  };
};

// A connection to the server's maintenance database ("postgres", which every cluster has), where
// CREATE, ALTER and DROP DATABASE work.
const withAdmin = async <T>(work: (client: pg.Client) => Promise<T>): Promise<T> => {
  const client = new pg.Client({ ...postgresConfig(), database: 'postgres' });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
};

export const adminQuery = async (sql: string): Promise<void> =>
  withAdmin(async (client) => {
    await client.query(sql);
  });

interface Boundary {
  // the migration the template stops just before
  target: string;
  // how many migrations the template holds: the target's position in the chain
  index: number;
  // the template's database name
  database: string;
}

// One boundary per migration, each named by a hash of this file and of the migrations before it.
const boundaries = async (): Promise<Array<Boundary>> => {
  const names = await listMigrations();
  const hash = createHash('sha256').update(await readFile(import.meta.path));
  const result: Array<Boundary> = [];
  for (const [index, target] of names.entries()) {
    const digest = hash.copy().digest('hex').slice(0, 20);
    result.push({
      target,
      index,
      database: `${TEMPLATE_PREFIX}${Number.parseInt(target, 10)}_${digest}`,
    });
    hash.update(`${target}\0`);
    hash.update(await readFile(join(MIGRATIONS_DIR, `${target}.ts`)));
    hash.update('\0');
  }
  return result;
};

const boundaryOf = (all: Array<Boundary>, target: string): Boundary => {
  const found = all.find((boundary) => boundary.target === target);
  if (found === undefined) throw new Error(`No migration named "${target}"`);
  return found;
};

// The boundaries the startMigrationDatabase calls in server/test name.
const requestedTargets = async (): Promise<Array<string>> => {
  const call = /startMigrationDatabase\(\s*(?:'([^']+)'|([A-Za-z_$][\w$]*))\s*\)/g;
  const targets = new Set<string>();
  const files = (await readdir(import.meta.dir)).filter((file) => file.endsWith('.test.ts'));
  for (const file of files) {
    const source = await readFile(join(import.meta.dir, file), 'utf8');
    for (const [, literal, constant] of source.matchAll(call)) {
      const target = literal ?? new RegExp(`const ${constant} = '([^']+)'`).exec(source)?.[1];
      if (target === undefined) {
        throw new Error(
          `${file}: startMigrationDatabase(${constant}) names no boundary this file can read; pass a string literal or a const declared in the file`,
        );
      }
      targets.add(target);
    }
  }
  return [...targets];
};

// Applies `names` to the work database, each in its own transaction, as the migration tests did.
const applyChain = async (
  database: string,
  names: Array<string>,
  migrationUtils: typeof import('../database/migration-utils'),
): Promise<void> => {
  const { host, port, user, password } = postgresConfig();
  const connection = new Sequelize({
    dialect: 'postgres',
    host,
    port,
    username: user,
    password,
    database,
    logging: false,
    pool: { max: 1, min: 0 },
  });
  try {
    for (const name of names) {
      const migration = await migrationUtils.loadMigration(name);
      await connection.transaction(async (transaction) => migration.up(transaction));
    }
  } finally {
    await connection.close();
  }
};

// Drops every template the files no longer name and any work database a crashed build left, then
// builds each requested boundary that is missing. Returns how many it built.
const buildTemplates = async (
  targets: Array<string>,
  migrationUtils: typeof import('../database/migration-utils'),
): Promise<number> => {
  const all = await boundaries();
  const wanted = [...new Set(targets)]
    .map((target) => boundaryOf(all, target))
    .sort((a, b) => a.index - b.index);
  const current = new Set(all.map((boundary) => boundary.database));
  const names = all.map((boundary) => boundary.target);

  return withAdmin(async (client) => {
    await client.query('SELECT pg_advisory_lock($1)', [BUILD_LOCK_KEY]);
    const { rows } = await client.query<{ datname: string }>(
      `SELECT datname FROM pg_database WHERE starts_with(datname, 'hub_tpl')`,
    );
    const ready = new Set<string>();
    for (const { datname } of rows) {
      if (current.has(datname)) {
        ready.add(datname);
        continue;
      }
      await client.query(`ALTER DATABASE "${datname}" WITH IS_TEMPLATE false`);
      await client.query(`DROP DATABASE "${datname}" WITH (FORCE)`);
    }

    let built = 0;
    for (const boundary of wanted) {
      if (ready.has(boundary.database)) continue;
      const base = all.slice(0, boundary.index).findLast((below) => ready.has(below.database));
      const work = `${WORK_PREFIX}${Number.parseInt(boundary.target, 10)}`;
      await client.query(
        `CREATE DATABASE "${work}"${base === undefined ? '' : ` TEMPLATE "${base.database}"`}`,
      );
      await applyChain(work, names.slice(base?.index ?? 0, boundary.index), migrationUtils);
      await client.query(`ALTER DATABASE "${work}" WITH IS_TEMPLATE true ALLOW_CONNECTIONS false`);
      await client.query(`ALTER DATABASE "${work}" RENAME TO "${boundary.database}"`);
      ready.add(boundary.database);
      built += 1;
    }
    // see the header: the new templates' dirty pages, written once here instead of mid-suite. An
    // optimisation only, and CHECKPOINT needs superuser, so a refusal is logged and the build stands.
    if (built > 0) {
      await client.query('CHECKPOINT').catch((error: unknown) => {
        console.warn(`migration templates: CHECKPOINT skipped (${String(error)})`);
      });
    }
    return built;
  });
};

// Builds the template before `target` in a process of its own (see the header).
const buildOnDemand = async (target: string): Promise<void> => {
  const child = Bun.spawn(['bun', import.meta.path, target], { stdout: 'ignore', stderr: 'pipe' });
  const [stderr, exitCode] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  if (exitCode !== 0) throw new Error(`Building the template before ${target} failed: ${stderr}`);
};

// Postgres's answer to a CREATE DATABASE whose template does not exist
const NO_SUCH_DATABASE = '3D000';

// A fresh clone of the template holding every migration before `target`, made under the clone guard
// (see the header), with the template built first when it is missing. The caller connects to the
// clone, then calls release.
export const cloneMigrationTemplate = async (
  target: string,
): Promise<{ database: string; release: () => Promise<void> }> => {
  const { database: template } = boundaryOf(await boundaries(), target);
  const database = `${CLONE_PREFIX}${crypto.randomUUID().replaceAll('-', '')}`;
  const create = `CREATE DATABASE "${database}" TEMPLATE "${template}"`;
  const client = new pg.Client({ ...postgresConfig(), database: 'postgres' });
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock_shared($1)', [CLONE_LOCK_KEY]);
    try {
      await client.query(create);
    } catch (error) {
      if ((error as { code?: string }).code !== NO_SUCH_DATABASE) throw error;
      await buildOnDemand(target);
      await client.query(create);
    }
  } catch (error) {
    await client.end();
    throw error;
  }
  return {
    database,
    // ending the connection releases the lock
    release: async () => client.end(),
  };
};

// Sends the clone's DROP DATABASE and returns without waiting for it to finish (see the header).
export const dropClone = async (database: string): Promise<void> => {
  const client = new pg.Client({ ...postgresConfig(), database: 'postgres' });
  await client.connect();
  const drop = async (): Promise<void> => {
    try {
      await client.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    } finally {
      await client.end();
    }
  };
  // Started, not awaited: the query is on its way once this returns. A failed drop leaves the clone
  // to the next run's sweep, which is all a failure here can mean.
  drop().catch(() => undefined);
};

// Drops every clone no test is connected to (see the header), side by side. Returns how many.
const sweepClones = async (): Promise<number> =>
  withAdmin(async (client) => {
    await client.query('SELECT pg_advisory_lock($1)', [CLONE_LOCK_KEY]);
    const { rows } = await client.query<{ datname: string }>(
      `SELECT datname FROM pg_database AS d
       WHERE starts_with(datname, $1)
         AND NOT EXISTS (SELECT 1 FROM pg_stat_activity AS a WHERE a.datname = d.datname)`,
      [CLONE_PREFIX],
    );
    await Promise.all(
      rows.map(async ({ datname }) =>
        adminQuery(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`),
      ),
    );
    return rows.length;
  });

// `bun server/test/migration-templates.ts [<migration>...]`: builds the boundaries named, or with
// none named, those the test files ask for and drops the last runs' clones (the start of
// `bun run test`).
if (import.meta.main) {
  const started = performance.now();
  // see the header: the models connect here once, to a database no migration writes, and close
  Bun.env['POSTGRES_DB'] = 'postgres';
  Bun.env['DB_POOL_MAX'] = '1';
  Bun.env['DB_POOL_MIN'] = '0';
  const { sequelize } = await import('../database/models');
  // queued behind the models' own check on the one pooled connection, so both finish before close
  await sequelize.authenticate();
  await sequelize.close();
  const migrationUtils = await import('../database/migration-utils');
  const named = process.argv.slice(2);
  const targets = named.length > 0 ? named : await requestedTargets();
  const [swept, built] = await Promise.all([
    named.length > 0 ? 0 : sweepClones(),
    buildTemplates(targets, migrationUtils),
  ]);
  console.log(
    `Migration templates: ${targets.length} boundaries, ${built} built, ${swept} old clones dropped, in ${Math.round(performance.now() - started)} ms`,
  );
}
