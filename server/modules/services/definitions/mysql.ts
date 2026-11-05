import { SQL } from 'bun';
import {
  ADMIN_LOCK_WAIT_SECONDS,
  ADMIN_WORK_MS,
  adminDeadline,
  checkNames,
  DATABASE_ENV,
  passwordLiteral,
} from '../definition';
import type { AdminTarget, ServiceDefinition } from '../definition';

/*
 * MySQL, one container per version shared by every project (shared-instance): each project gets a
 * user whose grants cover only its own databases and its scratch databases named `<database>_*`,
 * which a test suite may create for itself. The official image's root is the admin.
 *
 * Projects share the server, so their names must not overlap. A scratch grant `shop\_%` would also
 * cover another project's `shop_test`, so the attachments refuse a database name that collides with
 * one another grant on the instance owns (namesCollide: equal, or one is the other plus `_` and
 * more), provision refuses one that collides with `reserved` all the same, and deprovision drops
 * none of `reserved`, none that extends one of them, and never a system schema. Names that are, or
 * whose scratch names could be, a system schema (mysql, sys, information_schema and
 * performance_schema, so information and performance too) are refused outright. A project's user
 * is named apart from its databases (definition.ts ProjectGrant), so one project's provision never
 * resets another's password.
 *
 * MySQL 8 and later authenticate a new user with caching_sha2_password, whose first login fails
 * without TLS (ERR_MYSQL_PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED); 5.7 uses mysql_native_password and
 * works either way. So clientTls says which versions need it, and the hub's admin connection uses
 * it too. The server's certificate is the self-signed one it makes on first start, so it is not
 * verified: the connection runs on the services network, which only the hub and the daemon join.
 *
 * The oldest server this works with is 5.7.6, which brought CREATE USER IF NOT EXISTS and ALTER USER
 * ... IDENTIFIED BY; an allowed version is a free-form tag, so an older one fails its provisioning.
 * A read's own time limit (max_execution_time) came in 5.7.8 and is set only on a server that has
 * it; an older server's reads are bounded by the connection's deadline alone.
 */

const ADMIN_USER = 'root';

// MySQL's user names stop at 32 characters; the system schemas, the names whose scratch databases
// would match one (information_*, performance_*), and the admin are not a project's
const NAME =
  /^(?!(?:root|mysql|sys|information_schema|performance_schema|information|performance)$)[a-z][a-z0-9_]{0,31}$/;

const SYSTEM_SCHEMAS = new Set(['mysql', 'sys', 'information_schema', 'performance_schema']);

/*
 * Whether two database names on one shared instance overlap: equal, or one is the other followed by
 * `_` and more, so the first one's scratch grant (`<name>\_%`) or its deprovision would reach the
 * other. The attachments refuse a new name that collides with one already attached to the instance.
 */
export const namesCollide = (a: string, b: string): boolean =>
  a === b || a.startsWith(`${b}_`) || b.startsWith(`${a}_`);

// Whether a database belongs to another grant: one of `reserved`, or a scratch database of one.
const ownedByOther = (name: string, reserved: ReadonlyArray<string>): boolean =>
  reserved.some((other) => name === other || name.startsWith(`${other}_`));

/*
 * The databases deprovision drops for `own` among the schemas the server holds: each of `own` and
 * each scratch database of one (`<database>_...`), minus what another grant owns and the system
 * schemas. Pure, so the rule is tested without a server.
 */
export const databasesToDrop = (
  own: ReadonlyArray<string>,
  existing: ReadonlyArray<string>,
  reserved: ReadonlyArray<string>,
): Array<string> =>
  existing.filter(
    (name) =>
      own.some((database) => name === database || name.startsWith(`${database}_`)) &&
      !ownedByOther(name, reserved) &&
      !SYSTEM_SCHEMAS.has(name),
  );

const clientTls = (version: string): boolean => !version.startsWith('5.');

// Whether the server (its VERSION(), `5.7.44` or `8.4.3-log`) has max_execution_time, from 5.7.8; a
// version that does not read as one is taken to lack it, since the connection's deadline still holds.
export const capsReadTime = (serverVersion: string): boolean => {
  const parts = /^(\d+)\.(\d+)\.(\d+)/.exec(serverVersion);
  if (parts === null) return false;
  const [major, minor, patch] = parts.slice(1).map(Number) as [number, number, number];
  return major > 5 || (major === 5 && (minor > 7 || (minor === 7 && patch >= 8)));
};

// matched here rather than with LIKE, whose `_` and escapes would need getting right twice
const schemata = async (sql: SQL): Promise<Array<string>> =>
  (
    await sql<Array<{ name: string }>>`SELECT schema_name AS name FROM information_schema.schemata`
  ).map(({ name }) => name);

// Drops the grant's databases and their scratch databases, minus what another grant owns; answers
// the names it dropped.
const dropOwn = async (
  sql: SQL,
  grant: { databases: ReadonlyArray<string>; reserved: ReadonlyArray<string> },
): Promise<Array<string>> => {
  const names = databasesToDrop(grant.databases, await schemata(sql), grant.reserved);
  for (const name of names) {
    await sql.unsafe(`DROP DATABASE IF EXISTS \`${name.replaceAll('`', '``')}\``);
  }
  return names;
};

const withAdmin = async <T>(admin: AdminTarget, work: (sql: SQL) => Promise<T>): Promise<T> => {
  const sql = new SQL({
    adapter: 'mysql',
    hostname: admin.host,
    port: admin.port,
    username: admin.user,
    password: admin.password,
    max: 1,
    connectionTimeout: 10,
    ...(clientTls(admin.version) ? { tls: { rejectUnauthorized: false } } : {}),
  });
  const run = async (): Promise<T> => {
    // a statement waits at most this long for a table or metadata lock (a client holding one on a
    // database being dropped), and a read runs at most the work's whole deadline
    await sql.unsafe(`SET SESSION lock_wait_timeout = ${ADMIN_LOCK_WAIT_SECONDS}`);
    const [server] = await sql<Array<{ version: string }>>`SELECT VERSION() AS version`;
    if (capsReadTime(server?.version ?? '')) {
      await sql.unsafe(`SET SESSION max_execution_time = ${ADMIN_WORK_MS}`);
    }
    return work(sql);
  };
  try {
    return await adminDeadline('MySQL', run(), async () => sql.close({ timeout: 0 }));
  } finally {
    await sql.close({ timeout: 0 });
  }
};

// A database name as GRANT reads it, where `_` and `%` are wildcards: escaped, so a grant on
// `shop_a` covers that database and not every name with any one character in the underscore's place.
const grantName = (database: string): string => database.replaceAll(/[_%]/g, (c) => `\\${c}`);

export const mysql: ServiceDefinition = {
  name: 'mysql',
  label: 'MySQL',
  repository: 'mysql',
  tagOf: (version) => version,
  defaultVersions: ['9.7'],
  containerPort: 3306,
  dataPath: () => '/var/lib/mysql',
  clientTls,
  isolation: 'shared-instance',
  memoryMb: 768,
  command: (memoryMb) => [
    `--innodb-buffer-pool-size=${Math.max(64, Math.floor(memoryMb / 3))}M`,
    '--max-connections=100',
  ],
  adminUser: ADMIN_USER,
  adminPasswordEnv: 'MYSQL_ROOT_PASSWORD',
  healthcheck: {
    // over TCP: the image's first-run setup runs a server with networking off, so this passes only
    // once the real server listens
    test: [
      'CMD-SHELL',
      `MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -h127.0.0.1 -u${ADMIN_USER} -e "select 1"`,
    ],
    intervalMs: 1000,
    startIntervalMs: 200,
    startPeriodMs: 180_000,
    retries: 3,
  },
  namePattern: NAME,

  provision: async (admin, grant) => {
    checkNames(mysql, [grant.user, ...grant.databases]);
    for (const database of grant.databases) {
      const other = grant.reserved.find((name) => namesCollide(database, name));
      if (other !== undefined) {
        throw new Error(
          `MySQL database "${database}" overlaps "${other}", which another project uses on this server`,
        );
      }
    }
    const password = passwordLiteral(grant.password);
    return withAdmin(admin, async (sql) => {
      const [found] = await sql<
        Array<{ found: number }>
      >`SELECT 1 AS found FROM mysql.user WHERE user = ${grant.user}`;
      await sql.unsafe(`CREATE USER IF NOT EXISTS '${grant.user}'@'%' IDENTIFIED BY ${password}`);
      // an attach's user that existed is an orphan: none of its old grants outlives the attach
      if (found !== undefined && grant.startOver === true) {
        await sql.unsafe(`REVOKE ALL PRIVILEGES, GRANT OPTION FROM '${grant.user}'@'%'`);
      }
      // brings the password up to date on a user that existed
      await sql.unsafe(`ALTER USER '${grant.user}'@'%' IDENTIFIED BY ${password}`);
      const databasesCreated: Array<string> = [];
      for (const database of grant.databases) {
        const [exists] = await sql<
          Array<{ found: number }>
        >`SELECT 1 AS found FROM information_schema.schemata WHERE schema_name = ${database}`;
        await sql.unsafe(`CREATE DATABASE IF NOT EXISTS \`${database}\``);
        if (exists === undefined) databasesCreated.push(database);
        await sql.unsafe(`GRANT ALL ON \`${grantName(database)}\`.* TO '${grant.user}'@'%'`);
        // and its scratch databases, <database>_<anything>
        await sql.unsafe(`GRANT ALL ON \`${grantName(database)}\\_%\`.* TO '${grant.user}'@'%'`);
      }
      return { userCreated: found === undefined, databasesCreated };
    });
  },

  deprovision: async (admin, grant) => {
    checkNames(mysql, [grant.user, ...grant.databases]);
    await withAdmin(admin, async (sql) => {
      await dropOwn(sql, grant);
      await sql.unsafe(`DROP USER IF EXISTS '${grant.user}'@'%'`);
    });
  },

  // the user stays, so its grants on each dropped name and that name's scratch pattern are revoked:
  // MySQL keeps a grant after its database goes, and it would reach a database another project
  // attaches under the same name later
  dropDatabases: async (admin, grant) => {
    checkNames(mysql, [grant.user, ...grant.databases]);
    return withAdmin(admin, async (sql) => {
      const dropped = await dropOwn(sql, grant);
      for (const name of new Set([...grant.databases, ...dropped])) {
        const plain = grantName(name);
        const rows = await sql<Array<{ db: string }>>`
          SELECT Db AS db FROM mysql.db
           WHERE User = ${grant.user} AND Host = '%' AND (Db = ${plain} OR Db = ${`${plain}\\_%`})`;
        for (const { db } of rows) {
          await sql.unsafe(
            `REVOKE ALL PRIVILEGES ON \`${db.replaceAll('`', '``')}\`.* FROM '${grant.user}'@'%'`,
          );
        }
      }
      return dropped;
    });
  },

  listDatabases: async (admin) => withAdmin(admin, async (sql) => schemata(sql)),

  // mysql.db holds each database-level grant with its name as GRANT read it, a LIKE pattern (`_`
  // and `%` escaped for a plain name, `shop\_%` for the scratch grant), so a name is matched with LIKE
  granteesOf: async (admin, databases) =>
    withAdmin(admin, async (sql) => {
      const out = new Map<string, Array<string>>();
      for (const database of databases) {
        const rows = await sql<
          Array<{ user: string }>
        >`SELECT DISTINCT User AS user FROM mysql.db WHERE ${database} LIKE Db`;
        out.set(
          database,
          rows.map(({ user }) => user),
        );
      }
      return out;
    }),

  hasDatabases: true,
  namesCollide,
  defaultEnv: DATABASE_ENV,
  notes: (version) =>
    clientTls(version)
      ? [
          `MySQL ${version} signs a new user in with caching_sha2_password, which needs TLS on the first login: DATABASE_URL asks for it (sslmode=require); a client built from the separate variables must turn TLS on itself. The server's certificate is self-signed, so do not verify it.`,
        ]
      : [],

  // over TLS where the version needs it (clientTls): Bun's client reads `sslmode` from the URL
  exposedValues: ({ host, port, version }, { user, password, database }) => ({
    host,
    port,
    user,
    password,
    database,
    url: `mysql://${user}:${password}@${host}:${port}/${database}${clientTls(version) ? '?sslmode=require' : ''}`,
  }),
};
