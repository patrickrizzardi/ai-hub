import { SQL } from 'bun';
import { checkNames, passwordLiteral } from '../definition';
import type { AdminTarget, ServiceDefinition } from '../definition';

/*
 * Postgres, one container per project (instance-per-project): no project can see another's
 * databases, so a project's role may create databases, which test suites do for a scratch database
 * per file. The official image's `postgres` superuser is the admin.
 *
 * A project's databases are owned by its role, and CONNECT and TEMPORARY are taken from PUBLIC on
 * each, so a second role on the same instance (none today) would not get in by default.
 */

const ADMIN_USER = 'postgres';

// Postgres's identifier rules without quoting, short of its 63-byte limit, and none of the names
// the server reserves for itself
const NAME = /^(?!pg_)(?!postgres$)[a-z_][a-z0-9_]{0,62}$/;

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
  try {
    return await work(sql);
  } finally {
    await sql.close();
  }
};

// the SQLSTATE of an error from Bun's Postgres client, which it puts in errno
const codeOf = (error: unknown): string | undefined =>
  typeof error === 'object' && error !== null && 'errno' in error ? String(error.errno) : undefined;

// an identifier the server reported, quoted whatever it holds
const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`;

const major = (version: string): number => Number.parseInt(version, 10);

export const postgres: ServiceDefinition = {
  name: 'postgres',
  label: 'Postgres',
  repository: 'postgres',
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
    const password = passwordLiteral(grant.password);
    return withAdmin(admin, async (sql) => {
      const [role] = await sql<
        Array<{ found: number }>
      >`SELECT 1 AS "found" FROM pg_roles WHERE rolname = ${grant.user}`;
      let userCreated = false;
      if (role === undefined) {
        try {
          await sql.unsafe(`CREATE ROLE "${grant.user}" LOGIN CREATEDB PASSWORD ${password}`);
          userCreated = true;
        } catch (error) {
          // 42710 duplicate_object: another provision created it since the check
          if (codeOf(error) !== '42710') throw error;
        }
      }
      // brings the password and the rights up to date on a role that existed
      if (!userCreated) {
        await sql.unsafe(`ALTER ROLE "${grant.user}" LOGIN CREATEDB PASSWORD ${password}`);
      }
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

  deprovision: async (admin, grant) => {
    checkNames(postgres, [grant.user, ...grant.databases]);
    await withAdmin(admin, async (sql) => {
      // its own databases and every scratch database its role made
      const owned = await sql<Array<{ datname: string }>>`
        SELECT d.datname FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba
         WHERE r.rolname = ${grant.user}`;
      const names = new Set([...grant.databases, ...owned.map((row) => row.datname)]);
      for (const database of names) {
        await sql.unsafe(`DROP DATABASE IF EXISTS ${quoted(database)} WITH (FORCE)`);
      }
      await sql.unsafe(`DROP ROLE IF EXISTS "${grant.user}"`);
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
};
