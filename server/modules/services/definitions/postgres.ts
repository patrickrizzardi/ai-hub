import { SQL } from 'bun';
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import {
  ADMIN_LOCK_WAIT_SECONDS,
  ADMIN_WORK_MS,
  adminDeadline,
  checkNames,
  DATABASE_ENV,
  databasesToDrop,
  passwordLiteral,
} from '../definition';
import type {
  AdminTarget,
  DropGrant,
  ProjectGrant,
  Reversal,
  ServiceDefinition,
} from '../definition';

// cspell:words NOBYPASSRLS NOCREATEROLE NOREPLICATION NOSUPERUSER SASLprep

/*
 * Postgres, one container per project (instance-per-project). The official image's `postgres`
 * superuser is the admin. Each database an attachment names has a role of its own (the first the
 * attachment's, definition.ts ProjectGrant) that owns it, and CONNECT and TEMPORARY are taken from
 * PUBLIC on each, so a database's role cannot connect to a sibling database of the same attachment.
 * A role is never a superuser and cannot create roles, replicate or bypass row security; it keeps
 * CREATEDB, the one way Postgres has to let a test suite make a scratch database per file. A
 * database a role makes that way gets Postgres's default ACL, CONNECT for PUBLIC, so another role
 * of the same project's instance can connect to it, though not read its tables, which its maker
 * owns.
 *
 * takeOver moves a database from the attachment's role to its own: REASSIGN OWNED, run inside each
 * database of the family, moves every object there, and also every database the old role owns (a
 * shared object), so a last pass sets each database it owned before to the role it belongs to.
 *
 * The project's password never reaches the server: CREATE ROLE and ALTER ROLE send a SCRAM-SHA-256
 * verifier computed here (scramVerifier), which the server stores as it is. And the server is
 * started with log_min_error_statement=panic, so a statement that fails is not written to its log,
 * whose last lines the hub keeps when a start fails.
 *
 * There is no deprovision: a detach removes the project's instance whole (attachments.ts), and a
 * failed attach takes back only what it made (madeByAttempt.ts, revert). postgresChoicesForTests,
 * at the end, is for the tests alone.
 */

const ADMIN_USER = 'postgres';

// Postgres's identifier rules without quoting, short of its 63-byte limit, and none of the names
// the server reserves for itself: pg_*, its admin, the template databases, and the role names CREATE
// ROLE refuses (public, none, and the current_user family)
const NAME =
  /^(?!pg_)(?!(?:postgres|template0|template1|public|none|current_user|session_user|current_role)$)[a-z_][a-z0-9_]{0,62}$/;

const SCRAM_ITERATIONS = 4096;

/*
 * The SCRAM-SHA-256 verifier Postgres stores for a password (RFC 5802, RFC 7677):
 * SCRAM-SHA-256$<iterations>:<salt>$<StoredKey>:<ServerKey>, base64. A password of
 * generatePassword's alphabet needs no SASLprep. The salt is random unless given (for a test
 * against a published vector).
 */
export const scramVerifier = (
  password: string,
  {
    salt = randomBytes(16),
    iterations = SCRAM_ITERATIONS,
  }: { salt?: Buffer; iterations?: number } = {},
): string => {
  const salted = pbkdf2Sync(password, salt, iterations, 32, 'sha256');
  const clientKey = createHmac('sha256', salted).update('Client Key').digest();
  const storedKey = createHash('sha256').update(clientKey).digest();
  const serverKey = createHmac('sha256', salted).update('Server Key').digest();
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey.toString('base64')}:${serverKey.toString('base64')}`;
};

const withAdmin = async <T>(admin: AdminTarget, work: (sql: SQL) => Promise<T>): Promise<T> => {
  const sql = new SQL({
    adapter: 'postgres',
    hostname: admin.host,
    port: admin.port,
    username: admin.user,
    password: admin.password,
    database: 'postgres',
    max: 1,
    connectionTimeout: 10,
  });
  const run = async (): Promise<T> => {
    // a statement waits at most this long for a lock (a session holding one on a database being
    // dropped) and runs at most the work's whole deadline
    await sql.unsafe(`SET lock_timeout = '${ADMIN_LOCK_WAIT_SECONDS}s'`);
    await sql.unsafe(`SET statement_timeout = '${ADMIN_WORK_MS / 1000}s'`);
    return work(sql);
  };
  try {
    return await adminDeadline('Postgres', run(), async () => sql.close({ timeout: 0 }));
  } finally {
    await sql.close({ timeout: 0 });
  }
};

// the SQLSTATE of an error from Bun's Postgres client, which it puts in errno
const codeOf = (error: unknown): string | undefined =>
  typeof error === 'object' && error !== null && 'errno' in error ? String(error.errno) : undefined;

// an identifier the server reported, quoted whatever it holds
const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`;

const major = (version: string): number => Number.parseInt(version, 10);

/*
 * The databases a drop takes on this server (definition.ts databasesToDrop over what it holds): each
 * named database that exists, and each database the project's role made whose name extends a named
 * one with `_` (a test suite's scratch database, a session's copy). One the admin made is never a
 * scratch database, so it is never taken for one.
 */
const dropChoice = async (sql: SQL, grant: DropGrant): Promise<Array<string>> => {
  const owned = await sql<Array<{ datname: string }>>`
    SELECT d.datname FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba
     WHERE r.rolname = ${grant.user}`;
  const existing = new Set(
    (await sql<Array<{ datname: string }>>`SELECT datname FROM pg_database`).map(
      ({ datname }) => datname,
    ),
  );
  return databasesToDrop(grant, [
    ...grant.databases.filter((name) => existing.has(name)),
    ...owned.map(({ datname }) => datname),
  ]);
};

// The databases an undo drops (Reversal): of the ones it names, those the project's role owns, so
// one the admin or another role made is never taken, whatever the record says.
const revertChoice = async (sql: SQL, reversal: Reversal): Promise<Array<string>> => {
  const owned = new Set(
    (
      await sql<Array<{ datname: string }>>`
        SELECT d.datname FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba
         WHERE r.rolname = ${reversal.user}`
    ).map(({ datname }) => datname),
  );
  return [...new Set(reversal.databases)].filter((name) => owned.has(name));
};

// A project role's rights, set on every provision so a role that existed is brought to them too.
const ROLE_RIGHTS = 'LOGIN CREATEDB NOSUPERUSER NOCREATEROLE NOREPLICATION NOBYPASSRLS';

/*
 * Drops a role. One that still owns a database its agent made under a name no attachment names
 * (2BP01, dependent objects) is kept with its data, but can no longer sign in.
 */
const dropRole = async (sql: SQL, role: string): Promise<void> => {
  try {
    await sql.unsafe(`DROP ROLE IF EXISTS ${quoted(role)}`);
  } catch (error) {
    if (codeOf(error) !== '2BP01') throw error;
    await sql.unsafe(`ALTER ROLE ${quoted(role)} NOLOGIN PASSWORD NULL`);
  }
};

// Runs `work` connected to one database as the admin (REASSIGN OWNED reaches only the current one).
const inDatabase = async (
  admin: AdminTarget,
  database: string,
  work: (sql: SQL) => Promise<void>,
): Promise<void> => {
  const sql = new SQL({
    adapter: 'postgres',
    hostname: admin.host,
    port: admin.port,
    username: admin.user,
    password: admin.password,
    database,
    max: 1,
    connectionTimeout: 10,
  });
  try {
    await sql.unsafe(`SET lock_timeout = '${ADMIN_LOCK_WAIT_SECONDS}s'`);
    await sql.unsafe(`SET statement_timeout = '${ADMIN_WORK_MS / 1000}s'`);
    await work(sql);
  } finally {
    await sql.close({ timeout: 0 });
  }
};

// definition.ts ProjectGrant takeOver, on Postgres (see the header); within the caller's deadline.
const takeOver = async (
  sql: SQL,
  admin: AdminTarget,
  user: string,
  move: NonNullable<ProjectGrant['takeOver']>,
): Promise<void> => {
  checkNames(postgres, [move.from, ...move.databases, ...move.keep]);
  const owned = (
    await sql<Array<{ datname: string }>>`
      SELECT d.datname FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba
       WHERE r.rolname = ${move.from}`
  ).map(({ datname }) => datname);
  const moving = databasesToDrop({ ...move, reserved: [] }, owned);
  if (moving.length === 0) return;
  for (const database of moving) {
    await inDatabase(admin, database, async (inside) => {
      await inside.unsafe(`REASSIGN OWNED BY ${quoted(move.from)} TO ${quoted(user)}`);
    });
  }
  for (const database of owned) {
    const owner = moving.includes(database) ? user : move.from;
    await sql.unsafe(`ALTER DATABASE ${quoted(database)} OWNER TO ${quoted(owner)}`);
  }
};

export const postgres: ServiceDefinition = {
  name: 'postgres',
  label: 'Postgres',
  repository: 'postgres',
  imageRegistry: {
    url: 'https://registry-1.docker.io',
    label: 'Docker Hub',
    repository: 'library/postgres',
    authHosts: ['auth.docker.io'],
  },
  tagOf: (version) => version,
  defaultVersions: ['18'],
  containerPort: 5432,
  // the image keeps its data under a version directory from 18 on, and refuses to start with a
  // volume on the old path
  dataPath: (version) =>
    major(version) >= 18 ? '/var/lib/postgresql' : '/var/lib/postgresql/data',
  clientTls: () => false,
  isolation: 'instance-per-project',
  memoryMb: 512,
  command: (memoryMb) => [
    'postgres',
    '-c',
    `shared_buffers=${Math.max(16, Math.floor(memoryMb / 4))}MB`,
    '-c',
    'max_connections=100',
    // a failing statement is not logged with its text (it may name a role or a database)
    '-c',
    'log_min_error_statement=panic',
  ],
  adminUser: ADMIN_USER,
  adminPasswordEnv: 'POSTGRES_PASSWORD',
  healthcheck: {
    // over TCP, so it answers only once the server listens: the image's first-run setup listens on
    // its socket alone
    test: ['CMD-SHELL', `pg_isready -U ${ADMIN_USER} -h 127.0.0.1`],
    intervalMs: 1000,
    startIntervalMs: 200,
    startPeriodMs: 120_000,
    retries: 3,
  },
  namePattern: NAME,

  provision: async (admin, grant) => {
    checkNames(postgres, [grant.user, ...grant.databases]);
    // checked for its alphabet, then sent only as its verifier, which holds no quote
    passwordLiteral(grant.password);
    const password = `'${scramVerifier(grant.password)}'`;
    return withAdmin(admin, async (sql) => {
      const [role] = await sql<
        Array<{ found: number }>
      >`SELECT 1 AS "found" FROM pg_roles WHERE rolname = ${grant.user}`;
      let userCreated = false;
      if (role === undefined) {
        try {
          await sql.unsafe(`CREATE ROLE "${grant.user}" ${ROLE_RIGHTS} PASSWORD ${password}`);
          userCreated = true;
        } catch (error) {
          // 42710 duplicate_object: another provision created it since the check
          if (codeOf(error) !== '42710') throw error;
        }
      }
      // brings the password and the rights up to date on a role that existed
      if (!userCreated) {
        await sql.unsafe(`ALTER ROLE "${grant.user}" ${ROLE_RIGHTS} PASSWORD ${password}`);
      }
      if (grant.takeOver !== undefined) await takeOver(sql, admin, grant.user, grant.takeOver);
      const databasesCreated: Array<string> = [];
      for (const database of grant.databases) {
        const [found] = await sql<
          Array<{ found: number }>
        >`SELECT 1 AS "found" FROM pg_database WHERE datname = ${database}`;
        if (found === undefined) {
          try {
            await sql.unsafe(`CREATE DATABASE "${database}" OWNER "${grant.user}"`);
            databasesCreated.push(database);
          } catch (error) {
            // 42P04 duplicate_database: another provision created it since the check
            if (codeOf(error) !== '42P04') throw error;
          }
        }
        await sql.unsafe(`REVOKE CONNECT, TEMPORARY ON DATABASE "${database}" FROM PUBLIC`);
      }
      return { userCreated, databasesCreated };
    });
  },

  exposedValues: ({ host, port }, { user, password, database }) => ({
    host,
    port,
    user,
    password,
    database,
    url: `postgres://${user}:${password}@${host}:${port}/${database}`,
  }),

  // the instance is the project's own; the role owns no grant that outlives a drop
  dropDatabases: async (admin, grant) => {
    checkNames(postgres, [grant.user, ...grant.databases]);
    return withAdmin(admin, async (sql) => {
      const names = await dropChoice(sql, grant);
      for (const database of names) {
        await sql.unsafe(`DROP DATABASE IF EXISTS ${quoted(database)} WITH (FORCE)`);
      }
      return names;
    });
  },

  // the role owns its databases, so no grant outlives a drop: none to read
  snapshot: async (admin, user) => {
    checkNames(postgres, [user]);
    return withAdmin(admin, async (sql) => {
      const [role] = await sql<
        Array<{ found: number }>
      >`SELECT 1 AS "found" FROM pg_roles WHERE rolname = ${user}`;
      return {
        databases: (await sql<Array<{ datname: string }>>`SELECT datname FROM pg_database`).map(
          ({ datname }) => datname,
        ),
        userExists: role !== undefined,
        grants: [],
      };
    });
  },

  revert: async (admin, reversal) => {
    checkNames(postgres, [reversal.user, ...reversal.databases]);
    await withAdmin(admin, async (sql) => {
      for (const database of await revertChoice(sql, reversal)) {
        await sql.unsafe(`DROP DATABASE IF EXISTS ${quoted(database)} WITH (FORCE)`);
      }
      if (reversal.dropUser && reversal.returnTo !== undefined) {
        // what the role took over goes back before it is dropped
        const owned = (
          await sql<Array<{ datname: string }>>`
            SELECT d.datname FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba
             WHERE r.rolname = ${reversal.user}`
        ).map(({ datname }) => datname);
        await takeOver(sql, admin, reversal.returnTo, {
          from: reversal.user,
          databases: owned,
          keep: [],
        });
      }
      if (reversal.dropUser) await dropRole(sql, reversal.user);
    });
  },

  listDatabases: async (admin) =>
    withAdmin(admin, async (sql) =>
      (await sql<Array<{ datname: string }>>`SELECT datname FROM pg_database`).map(
        ({ datname }) => datname,
      ),
    ),

  hasDatabases: true,
  namesCollide: (a, b) => a === b,
  defaultEnv: DATABASE_ENV,
  notes: () => [],
};

/*
 * Test-only: what dropDatabases and revert would drop, read from the server and dropping nothing,
 * for services-provision.test.ts against the real compose Postgres (a DROP DATABASE waits for a
 * checkpoint, longer than a test may take). Nothing in the hub calls these.
 */
export const postgresChoicesForTests = {
  drop: async (admin: AdminTarget, grant: DropGrant): Promise<Array<string>> => {
    checkNames(postgres, [grant.user, ...grant.databases]);
    return withAdmin(admin, async (sql) => dropChoice(sql, grant));
  },
  revert: async (admin: AdminTarget, reversal: Reversal): Promise<Array<string>> => {
    checkNames(postgres, [reversal.user, ...reversal.databases]);
    return withAdmin(admin, async (sql) => revertChoice(sql, reversal));
  },
};
