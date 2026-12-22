import { SQL } from 'bun';
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import {
  ADMIN_CONNECT_POLL_MS,
  ADMIN_CONNECT_WAIT_MS,
  ADMIN_LOCK_WAIT_SECONDS,
  ADMIN_WORK_MS,
  adminDeadline,
  checkNames,
  DATABASE_ENV,
  databasesToDrop,
  passwordLiteral,
  STARTING_CEILING_MS,
} from '../definition';
import type { AdminTarget, DropGrant, Reversal, ServiceDefinition } from '../definition';
import { reasonOf } from '../errors';

// cspell:words authid NOBYPASSRLS NOCREATEROLE NOREPLICATION NOSUPERUSER rolsuper SASLprep

/*
 * Postgres, one container per project. The official image's `postgres` superuser is the admin, and
 * the project's admin variables carry it. Each database an attachment names has a role of its own (the first the
 * attachment's, definition.ts ProjectGrant) that owns it, and CONNECT and TEMPORARY are taken from
 * PUBLIC on each, so a database's role cannot connect to a sibling database of the same attachment.
 * A role is never a superuser and cannot create roles, replicate or bypass row security; it keeps
 * CREATEDB, the one way Postgres has to let a test suite make a scratch database per file. A
 * database a role makes that way gets Postgres's default ACL, CONNECT for PUBLIC, so another role
 * of the same project's instance can connect to it, though not read its tables, which its maker
 * owns.
 *
 * Every provision brings each database it names to its own role (serveDatabase), whatever owned
 * it before: the attachment's role (before each database had its own) or a role a crashed attach
 * left. The move runs inside that database as one transaction (moveDatabase), so it is all or
 * nothing, and the next provision finishes one a failure stopped.
 *
 * The project's password never reaches the server: CREATE ROLE and ALTER ROLE send a SCRAM-SHA-256
 * verifier computed here (scramVerifier), which the server stores as it is. And the server is
 * started with log_min_error_statement=panic, so a statement that fails is not written to its log,
 * whose last lines the hub keeps when a start fails.
 *
 * A detach removes the project's instance whole (attachments.ts), and a failed attach takes back
 * only what it made (madeByAttempt.ts, revert). postgresChoicesForTests,
 * at the end, is for the tests alone.
 */

const ADMIN_USER = 'postgres';

// Postgres's identifier rules without quoting, short of its 63-byte limit, and none of the names
// the server reserves for itself: pg_*, its admin, the template databases, and the role names CREATE
// ROLE refuses (public, none, and the current_user family)
const NAME =
  /^(?!pg_)(?!(?:postgres|template0|template1|public|none|current_user|session_user|current_role)$)[a-z_][a-z0-9_]{0,62}$/;

const SCRAM_ITERATIONS = 4096;

export const POSTGRES_DATA_MEMORY_MB = 6144;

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

// the SQLSTATE of an error from Bun's Postgres client, which it puts in errno
const codeOf = (error: unknown): string | undefined =>
  typeof error === 'object' && error !== null && 'errno' in error ? String(error.errno) : undefined;

/*
 * Whether an error from opening a connection means the server is not accepting connections yet:
 * Bun's own connection codes (refused, closed before it was established, timed out), which is also
 * what a port forwarder with nothing behind it yet gives, or Postgres's 57P03 (cannot_connect_now:
 * starting up or in recovery). A wrong password or a missing database is not one, and fails at once.
 */
const notAcceptingYet = (error: unknown): boolean => {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : '';
  return (
    String(code).startsWith('ERR_POSTGRES_CONNECTION') ||
    codeOf(error) === '57P03' ||
    /ECONNREFUSED|ECONNRESET/.test(reasonOf(error))
  );
};

/*
 * A connection to `database` as the admin, its lock and statement limits set. The first statement
 * is what opens the connection, so a server that is not accepting connections yet (the published
 * address reaching nothing, or the server starting up) fails there, before anything has run: that
 * alone is tried again, with a new connection each time, every ADMIN_CONNECT_POLL_MS for up to
 * admin.connectWaitMs (ADMIN_CONNECT_WAIT_MS), and ends with an error that names the last
 * refusal and the time waited. Bun's client already retries a refused connection inside one
 * attempt, up to its connectionTimeout, which is cut to the time left so the wait stays bounded. Any other failure, and every failure after the connection is open,
 * throws at once. A server that answers the first try is not waited for.
 * O(waited / ADMIN_CONNECT_POLL_MS) connection attempts, O(1) memory.
 */
const openAdmin = async (admin: AdminTarget, database: string): Promise<SQL> => {
  const waitMs = admin.connectWaitMs ?? ADMIN_CONNECT_WAIT_MS;
  const began = Date.now();
  for (;;) {
    const leftSeconds = Math.ceil((waitMs - (Date.now() - began)) / 1000);
    const sql = new SQL({
      adapter: 'postgres',
      hostname: admin.host,
      port: admin.port,
      username: admin.user,
      password: admin.password,
      database,
      max: 1,
      connectionTimeout: Math.max(1, Math.min(10, leftSeconds)),
    });
    try {
      // a statement waits at most this long for a lock (a session holding one on a database being
      // dropped) and runs at most the work's whole deadline
      await sql.unsafe(`SET lock_timeout = '${ADMIN_LOCK_WAIT_SECONDS}s'`);
      await sql.unsafe(`SET statement_timeout = '${ADMIN_WORK_MS / 1000}s'`);
      return sql;
    } catch (error) {
      await sql.close({ timeout: 0 });
      if (!notAcceptingYet(error)) throw error;
      const waitedMs = Date.now() - began;
      if (waitedMs >= waitMs) {
        throw new Error(
          `Postgres did not accept connections for ${(waitedMs / 1000).toFixed(1)} s: ${reasonOf(error)}`,
        );
      }
      await Bun.sleep(Math.min(ADMIN_CONNECT_POLL_MS, waitMs - waitedMs));
    }
  }
};

const withAdmin = async <T>(admin: AdminTarget, work: (sql: SQL) => Promise<T>): Promise<T> => {
  const sql = await openAdmin(admin, 'postgres');
  try {
    return await adminDeadline('Postgres', work(sql), async () => sql.close({ timeout: 0 }));
  } finally {
    await sql.close({ timeout: 0 });
  }
};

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
  const sql = await openAdmin(admin, database);
  try {
    await work(sql);
  } finally {
    await sql.close({ timeout: 0 });
  }
};

// The database's owner, or null when it does not exist.
const ownerOf = async (sql: SQL, database: string): Promise<string | null> => {
  const [row] = await sql<Array<{ owner: string }>>`
    SELECT r.rolname AS owner FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba
     WHERE d.datname = ${database}`;
  return row?.owner ?? null;
};

/*
 * Makes `to` the owner of `database` and of every object in it that `from` owns, as one
 * transaction run inside that database, so a failure leaves it as it was and the next run moves it
 * whole. REASSIGN OWNED also hands over every other database `from` owns (they are shared
 * objects), so the same transaction sets each of those back to `from` before it commits: no other
 * database ever changes hands, even for a moment another connection could see.
 */
const moveDatabase = async (
  admin: AdminTarget,
  database: string,
  { from, to }: { from: string; to: string },
): Promise<void> => {
  checkNames(postgres, [database, from, to]);
  await inDatabase(admin, database, async (inside) => {
    await inside.begin(async (tx) => {
      const others = (
        await tx<Array<{ datname: string }>>`
          SELECT d.datname FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba
           WHERE r.rolname = ${from} AND d.datname <> ${database}`
      ).map(({ datname }) => datname);
      await tx.unsafe(`REASSIGN OWNED BY ${quoted(from)} TO ${quoted(to)}`);
      for (const other of others) {
        await tx.unsafe(`ALTER DATABASE ${quoted(other)} OWNER TO ${quoted(from)}`);
      }
      await tx.unsafe(`ALTER DATABASE ${quoted(database)} OWNER TO ${quoted(to)}`);
    });
  });
};

/*
 * Brings a database that exists to its user: owned by it, with every object inside that its
 * previous owner held moved with it (moveDatabase). On an instance of the project's own the only
 * roles are the project's and the admin, so the previous owner is another of the project's roles
 * (the attachment's own before each database had its own, or one a crashed attach left). A database
 * a superuser owns (one the admin made) only changes owner: nothing of the admin's is reassigned.
 */
const serveDatabase = async (
  sql: SQL,
  admin: AdminTarget,
  { database, owner, user }: { database: string; owner: string; user: string },
): Promise<void> => {
  if (owner === user) return;
  const [role] = await sql<Array<{ rolsuper: boolean }>>`
    SELECT rolsuper FROM pg_roles WHERE rolname = ${owner}`;
  if (role?.rolsuper === false) {
    await moveDatabase(admin, database, { from: owner, to: user });
    return;
  }
  await sql.unsafe(`ALTER DATABASE ${quoted(database)} OWNER TO ${quoted(user)}`);
};

// The advisory lock key that serializes role setup on one server (see withRoleSetupLock)
const ROLE_SETUP_LOCK_KEY = 4_491_001;

/*
 * Runs `setup`, a provision's CREATE ROLE or ALTER ROLE, holding a server-wide advisory lock.
 * Provisions of one project's user run side by side when several sessions launch at once (each
 * makes its own session copy as the same user), and Postgres does not serialize two statements that
 * write the same pg_authid row: concurrent ones fail with "tuple concurrently updated" or a unique
 * violation on pg_authid_rolname_index, SQLSTATE XX000 and 23505, which the check-then-create above
 * cannot see. The lock covers only the role statements, which take milliseconds, so the databases
 * of concurrent provisions are still made side by side. The wait for it counts against lock_timeout
 * (ADMIN_LOCK_WAIT_SECONDS), and it is released at once, or with the connection if that closes first.
 */
const withRoleSetupLock = async <T>(sql: SQL, setup: () => Promise<T>): Promise<T> => {
  await sql.unsafe(`SELECT pg_advisory_lock(${ROLE_SETUP_LOCK_KEY})`);
  try {
    return await setup();
  } finally {
    // best effort: the lock goes with the connection, and a failure here must not hide setup's own
    await sql.unsafe(`SELECT pg_advisory_unlock(${ROLE_SETUP_LOCK_KEY})`).catch(() => undefined);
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
  memoryMb: 512,
  // Postgres puts the dynamic shared memory of parallel queries in /dev/shm, and Docker's default
  // 64 MB ran out under many test databases at once ("could not resize shared memory segment ...
  // No space left on device"), after which a backend crashed and the server crash-recovered.
  // Pages are only taken from the host's memory when used, so the size is a ceiling, not a cost.
  sharedMemoryMb: 1024,
  dataInMemoryMb: POSTGRES_DATA_MEMORY_MB,
  command: (memoryMb) => [
    'postgres',
    '-c',
    `shared_buffers=${Math.max(16, Math.floor(memoryMb / 4))}MB`,
    '-c',
    'max_connections=100',
    '-c',
    'fsync=off',
    '-c',
    'synchronous_commit=off',
    '-c',
    'full_page_writes=off',
    // a failing statement is not logged with its text (it may name a role or a database)
    '-c',
    'log_min_error_statement=panic',
  ],
  adminUser: ADMIN_USER,
  adminPasswordEnv: 'POSTGRES_PASSWORD',
  healthcheck: {
    // over TCP, so it answers only once the server listens: the image's first-run setup listens on
    // its socket alone. While the server replays its log after a crash it refuses every probe, so
    // the check stays `starting` for STARTING_CEILING_MS, as long as the hub waits.
    test: ['CMD-SHELL', `pg_isready -U ${ADMIN_USER} -h 127.0.0.1`],
    intervalMs: 1000,
    startIntervalMs: 200,
    startPeriodMs: STARTING_CEILING_MS,
    retries: 3,
  },
  // Postgres 18, replaying its log after a crash, writes a `redo in progress` line every 10 s and
  // two lines for each probe the health check sends once a second, so without this the last lines
  // of a recovering container are all probes (tested on Postgres 18.7: 4.6 GB of log, 126 s)
  isProbeNoise: (line) =>
    /\b(FATAL|DETAIL):\s+(the database system is (starting up|not yet accepting connections)|Consistent recovery state has not been yet reached)/.test(
      line,
    ),
  // the statement text, the key and parameter values and the failing row of an earlier error: a
  // start's lines come from the container's whole log, which holds what projects sent it
  echoesUserData: (line) =>
    /\b(STATEMENT|QUERY):|\bDETAIL:\s+(Key \(|parameters:|Failing row contains)|\bCONTEXT:\s+SQL statement/.test(
      line,
    ),
  namePattern: NAME,

  provision: async (admin, grant) => {
    checkNames(postgres, [grant.user, ...grant.databases]);
    // checked for its alphabet, then sent only as its verifier, which holds no quote
    passwordLiteral(grant.password);
    const password = `'${scramVerifier(grant.password)}'`;
    return withAdmin(admin, async (sql) => {
      const userCreated = await withRoleSetupLock(sql, async () => {
        const [role] = await sql<
          Array<{ found: number }>
        >`SELECT 1 AS "found" FROM pg_roles WHERE rolname = ${grant.user}`;
        let created = false;
        if (role === undefined) {
          try {
            await sql.unsafe(`CREATE ROLE "${grant.user}" ${ROLE_RIGHTS} PASSWORD ${password}`);
            created = true;
          } catch (error) {
            // 42710 duplicate_object: another provision created it since the check
            if (codeOf(error) !== '42710') throw error;
          }
        }
        // brings the password and the rights up to date on a role that existed
        if (!created) {
          await sql.unsafe(`ALTER ROLE "${grant.user}" ${ROLE_RIGHTS} PASSWORD ${password}`);
        }
        return created;
      });
      const databasesCreated: Array<string> = [];
      for (const database of grant.databases) {
        const owner = await ownerOf(sql, database);
        if (owner === null) {
          try {
            await sql.unsafe(`CREATE DATABASE "${database}" OWNER "${grant.user}"`);
            databasesCreated.push(database);
          } catch (error) {
            // 42P04 duplicate_database: another provision created it since the check
            if (codeOf(error) !== '42P04') throw error;
            await serveDatabase(sql, admin, {
              database,
              owner: (await ownerOf(sql, database)) ?? grant.user,
              user: grant.user,
            });
          }
        } else {
          // the database is its user's whatever held it before: the attachment's own role before
          // databases had their own (migration 89), or a role a crashed attach left
          await serveDatabase(sql, admin, { database, owner, user: grant.user });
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
        // what the role was given goes back before it is dropped
        const owned = (
          await sql<Array<{ datname: string }>>`
            SELECT d.datname FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba
             WHERE r.rolname = ${reversal.user}`
        ).map(({ datname }) => datname);
        for (const database of owned) {
          await moveDatabase(admin, database, { from: reversal.user, to: reversal.returnTo });
        }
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
