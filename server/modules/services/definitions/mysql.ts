import { SQL } from 'bun';
import { checkNames, passwordLiteral } from '../definition';
import type { AdminTarget, ServiceDefinition } from '../definition';

/*
 * MySQL, one container per version shared by every project (shared-instance): each project gets a
 * user whose grants cover only its own databases and its scratch databases named `<database>_*`,
 * which a test suite may create for itself. The official image's root is the admin.
 *
 * MySQL 8 and later authenticate a new user with caching_sha2_password, whose first login fails
 * without TLS (ERR_MYSQL_PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED); 5.7 uses mysql_native_password and
 * works either way. So clientTls says which versions need it, and the hub's admin connection uses
 * it too. The server's certificate is the self-signed one it makes on first start, so it is not
 * verified: the connection runs on the services network, which only the hub and the daemon join.
 */

const ADMIN_USER = 'root';

// MySQL's user names stop at 32 characters; the system schemas and the admin are not a project's
const NAME = /^(?!(?:root|mysql|sys|information_schema|performance_schema)$)[a-z][a-z0-9_]{0,31}$/;

const clientTls = (version: string): boolean => !version.startsWith('5.');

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
  try {
    return await work(sql);
  } finally {
    await sql.close();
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
    const password = passwordLiteral(grant.password);
    return withAdmin(admin, async (sql) => {
      const [found] = await sql<
        Array<{ found: number }>
      >`SELECT 1 AS found FROM mysql.user WHERE user = ${grant.user}`;
      await sql.unsafe(`CREATE USER IF NOT EXISTS '${grant.user}'@'%' IDENTIFIED BY ${password}`);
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
      for (const database of grant.databases) {
        const scratch = await sql<Array<{ name: string }>>`
          SELECT schema_name AS name FROM information_schema.schemata
           WHERE schema_name LIKE ${`${grantName(database)}\\_%`}`;
        for (const { name } of scratch) {
          await sql.unsafe(`DROP DATABASE IF EXISTS \`${name.replaceAll('`', '``')}\``);
        }
        await sql.unsafe(`DROP DATABASE IF EXISTS \`${database}\``);
      }
      await sql.unsafe(`DROP USER IF EXISTS '${grant.user}'@'%'`);
    });
  },

  exposedValues: ({ host, port }, { user, password, database }) => ({
    host,
    port,
    user,
    password,
    database,
    url: `mysql://${user}:${password}@${host}:${port}/${database}`,
  }),
};
