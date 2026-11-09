import { SQL } from 'bun';
import {
  ADMIN_LOCK_WAIT_SECONDS,
  ADMIN_WORK_MS,
  adminDeadline,
  checkNames,
  DATABASE_ENV,
  databasesToDrop,
  passwordLiteral,
} from '../definition';
import type { AdminTarget, DropGrant, ServiceDefinition } from '../definition';

/*
 * MySQL, one container per version shared by every project (shared-instance): each database an
 * attachment names gets a user of its own (the first the attachment's, definition.ts ProjectGrant)
 * whose grants cover only that database and its scratch databases named `<database>_*`, which a
 * test suite may create for itself: database-level ALL, never GRANT OPTION, never a global
 * privilege. The official image's root is the admin.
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

/*
 * The schemas a drop takes among those the server holds: definition.ts databasesToDrop's rule
 * (each named database and each scratch database of one, minus what another grant owns or the
 * attachment keeps), never a system schema.
 */
export const schemasToDrop = (
  grant: Pick<DropGrant, 'databases' | 'keep' | 'reserved'>,
  existing: ReadonlyArray<string>,
): Array<string> =>
  databasesToDrop(
    grant,
    existing.filter((name) => !SYSTEM_SCHEMAS.has(name)),
  );

/*
 * The name a database-level grant in mysql.db is on, as GRANT wrote it (grantName): `shop\_a` is
 * shop_a, and the scratch pattern `shop\_a\_%` is shop_a too. Null for a pattern no grant of the
 * hub's writes (a bare `%`, a `_` or `%` left unescaped).
 */
export const grantedName = (db: string): string | null => {
  const base = db.endsWith('\\_%') ? db.slice(0, -3) : db;
  return /[_%\\]/.test(base.replaceAll('\\_', '')) ? null : base.replaceAll('\\_', '_');
};

// The user's database-level grants, each with the name it is on (grantedName).
const grantsOf = async (
  sql: SQL,
  user: string,
): Promise<Array<{ db: string; name: string | null }>> =>
  (
    await sql<
      Array<{ db: string }>
    >`SELECT Db AS db FROM mysql.db WHERE User = ${user} AND Host = '%'`
  ).map(({ db }) => ({ db, name: grantedName(db) }));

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

// Drops the grant's databases and their scratch databases, minus what another grant owns or the
// attachment keeps; answers the names it dropped.
const dropOwn = async (
  sql: SQL,
  grant: Pick<DropGrant, 'databases' | 'keep' | 'reserved'>,
): Promise<Array<string>> => {
  const names = schemasToDrop(grant, await schemata(sql));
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
  imageRegistry: {
    url: 'https://registry-1.docker.io',
    label: 'Docker Hub',
    repository: 'library/mysql',
    authHosts: ['auth.docker.io'],
  },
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
      // brings the password up to date on a user that existed
      await sql.unsafe(`ALTER USER '${grant.user}'@'%' IDENTIFIED BY ${password}`);
      const databasesCreated: Array<string> = [];
      const wanted = new Set<string>();
      for (const database of grant.databases) {
        const [exists] = await sql<
          Array<{ found: number }>
        >`SELECT 1 AS found FROM information_schema.schemata WHERE schema_name = ${database}`;
        await sql.unsafe(`CREATE DATABASE IF NOT EXISTS \`${database}\``);
        if (exists === undefined) databasesCreated.push(database);
        await sql.unsafe(`GRANT ALL ON \`${grantName(database)}\`.* TO '${grant.user}'@'%'`);
        // and its scratch databases, <database>_<anything>
        await sql.unsafe(`GRANT ALL ON \`${grantName(database)}\\_%\`.* TO '${grant.user}'@'%'`);
        wanted.add(grantName(database)).add(`${grantName(database)}\\_%`);
      }
      /*
       * An attach's user that existed is an orphan: none of its old grants outlives the attach. Its
       * other grants are revoked only now, once the new ones are in place, so a provision that
       * failed above left the orphan's data granted to it and still the project's to take back. The
       * hub grants a project's user database-level privileges only, never GRANT OPTION, so the
       * user's mysql.db rows are every grant it can hold.
       */
      if (found !== undefined && grant.startOver === true) {
        for (const { db } of await grantsOf(sql, grant.user)) {
          if (wanted.has(db)) continue;
          await sql.unsafe(
            `REVOKE ALL PRIVILEGES ON \`${db.replaceAll('`', '``')}\`.* FROM '${grant.user}'@'%'`,
          );
        }
      }
      /*
       * An attach takes back an orphan only when every grantee of it is the project's own
       * (attachmentPlan.ts adoptableOf), so any other user granted these names now is a stray
       * per-database user a crash left, whose password nobody holds: its grants on them go.
       */
      if (grant.startOver === true && wanted.size > 0) {
        for (const pattern of wanted) {
          const strays = await sql<Array<{ user: string }>>`
            SELECT User AS user FROM mysql.db
             WHERE Host = '%' AND User <> ${grant.user} AND Db = ${pattern}`;
          for (const { user } of strays) {
            checkNames(mysql, [user]);
            await sql.unsafe(
              `REVOKE ALL PRIVILEGES ON \`${pattern.replaceAll('`', '``')}\`.* FROM '${user}'@'%'`,
            );
          }
        }
      }
      if (grant.takeOver !== undefined) {
        const { from } = grant.takeOver;
        checkNames(mysql, [from]);
        const family = { ...grant.takeOver, reserved: [] };
        for (const { db, name } of await grantsOf(sql, from)) {
          if (name === null || databasesToDrop(family, [name]).length === 0) continue;
          await sql.unsafe(
            `REVOKE ALL PRIVILEGES ON \`${db.replaceAll('`', '``')}\`.* FROM '${from}'@'%'`,
          );
        }
      }
      return { userCreated: found === undefined, databasesCreated };
    });
  },

  snapshot: async (admin, user) => {
    checkNames(mysql, [user]);
    return withAdmin(admin, async (sql) => {
      const [found] = await sql<
        Array<{ found: number }>
      >`SELECT 1 AS found FROM mysql.user WHERE user = ${user} AND host = '%'`;
      return {
        databases: await schemata(sql),
        userExists: found !== undefined,
        grants: (await grantsOf(sql, user)).map(({ db, name }) => ({ on: db, name })),
      };
    });
  },

  // the grants given back first, so a database found before the attempt is never left with no
  // grantee by a revert that stops partway
  revert: async (admin, reversal) => {
    checkNames(mysql, [reversal.user, ...reversal.databases]);
    const on = (db: string): string => `\`${db.replaceAll('`', '``')}\`.*`;
    await withAdmin(admin, async (sql) => {
      for (const grant of reversal.regrant) {
        await sql.unsafe(`GRANT ALL ON ${on(grant.on)} TO '${reversal.user}'@'%'`);
      }
      for (const grant of reversal.revoke) {
        try {
          await sql.unsafe(`REVOKE ALL PRIVILEGES ON ${on(grant.on)} FROM '${reversal.user}'@'%'`);
        } catch (error) {
          // 1141 ER_NONEXISTING_GRANT: gone already
          if ((error as { errno?: unknown }).errno !== 1141) throw error;
        }
      }
      for (const database of reversal.databases) {
        if (SYSTEM_SCHEMAS.has(database)) continue;
        await sql.unsafe(`DROP DATABASE IF EXISTS \`${database.replaceAll('`', '``')}\``);
      }
      if (reversal.dropUser) await sql.unsafe(`DROP USER IF EXISTS '${reversal.user}'@'%'`);
    });
  },

  deprovision: async (admin, grant) => {
    checkNames(mysql, [...grant.users, ...grant.databases]);
    await withAdmin(admin, async (sql) => {
      await dropOwn(sql, { ...grant, keep: [] });
      for (const user of grant.users) await sql.unsafe(`DROP USER IF EXISTS '${user}'@'%'`);
    });
  },

  /*
   * The user stays, so every grant of its that a dropped name owns is revoked (the same rule as the
   * drop's, read on the name the grant is on): the name's own and its scratch pattern, and a session
   * copy's own and its pattern, whether its database is still there or its agent dropped it. MySQL
   * keeps a grant after its database goes, and it would reach a database another project attaches
   * under that name later. Grants on what the attachment keeps stay.
   */
  dropDatabases: async (admin, grant) => {
    checkNames(mysql, [grant.user, ...grant.databases]);
    return withAdmin(admin, async (sql) => {
      const dropped = await dropOwn(sql, grant);
      const owner = { databases: grant.databases, keep: grant.keep, reserved: [] };
      for (const { db, name } of await grantsOf(sql, grant.user)) {
        if (name === null || databasesToDrop(owner, [name]).length === 0) continue;
        await sql.unsafe(
          `REVOKE ALL PRIVILEGES ON \`${db.replaceAll('`', '``')}\`.* FROM '${grant.user}'@'%'`,
        );
      }
      return dropped;
    });
  },

  grantedTo: async (admin, user) =>
    withAdmin(admin, async (sql) =>
      (await grantsOf(sql, user)).flatMap(({ name }) => (name === null ? [] : [name])),
    ),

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
