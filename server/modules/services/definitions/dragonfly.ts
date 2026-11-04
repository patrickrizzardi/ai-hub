import { RedisClient } from 'bun';
import { checkNames, passwordLiteral } from '../definition';
import type { AdminTarget, ServiceDefinition } from '../definition';

// cspell:words nopass REPLICAOF

/*
 * Dragonfly (the Redis protocol), one container per project (instance-per-project), so nothing a
 * project's user does reaches another project. It has no databases to create: provision makes the
 * project's ACL user, with every command on every key and every pub/sub channel except the @admin
 * and @dangerous categories, so the user cannot change the ACL (and lock the hub out with
 * `ACL SETUSER default nopass`), the server's configuration, replication or its life (CONFIG,
 * SHUTDOWN, DEBUG, REPLICAOF). @dangerous also holds KEYS, FLUSHDB and FLUSHALL, which are given
 * back one by one: test suites flush between tests, the instance belongs to one project, and none
 * of the three can reach the hub's access to it. CLIENT is in neither category and is taken out
 * whole, since CLIENT KILL ends the hub's admin connection and CLIENT PAUSE stops the server;
 * Dragonfly takes no rule for one subcommand (`+client|setname` is refused), so CLIENT SETNAME,
 * SETINFO, ID and LIST go too. A client library that names its connection and ignores a refusal
 * (node-redis, which sends CLIENT SETINFO) works; one that fails on it does not. Channels are open
 * (`&*`), since test suites use pub/sub and every channel is the project's own. All of this is
 * checked against Dragonfly 1.38 by scripts/services-smoke.ts. Dragonfly
 * keeps ACL users in memory only, so the user is gone after every restart, and provision, which runs
 * on every start, makes it again (instances.ts runs the start hooks again after a restart the hub
 * did not make). The admin is the default user with the instance's requirepass.
 *
 * Dragonfly needs 256 MiB of --maxmemory per thread, so the thread count follows the memory.
 */

const NAME = /^(?!default$)[a-z][a-z0-9_]{0,63}$/;

const MIB_PER_THREAD = 256;

const withAdmin = async <T>(
  admin: AdminTarget,
  work: (client: RedisClient) => Promise<T>,
): Promise<T> => {
  const client = new RedisClient(
    `redis://${admin.user}:${encodeURIComponent(admin.password)}@${admin.host}:${admin.port}`,
    { autoReconnect: false, connectionTimeout: 10_000, enableOfflineQueue: false },
  );
  try {
    // with the offline queue off, a command sent before the connection is up fails at once
    await client.connect();
    return await work(client);
  } finally {
    client.close();
  }
};

const users = async (client: RedisClient): Promise<Array<string>> =>
  (await client.send('ACL', ['USERS'])) as Array<string>;

export const dragonfly: ServiceDefinition = {
  name: 'dragonfly',
  label: 'Dragonfly',
  repository: 'docker.dragonflydb.io/dragonflydb/dragonfly',
  // versions are written as released (1.38.0); the repository tags them v1.38.0
  tagOf: (version) => `v${version.replace(/^v/, '')}`,
  defaultVersions: ['1.38.0'],
  containerPort: 6379,
  dataPath: () => '/data',
  clientTls: () => false,
  isolation: 'instance-per-project',
  memoryMb: 256,
  command: (memoryMb) => [
    `--maxmemory=${memoryMb}mb`,
    `--proactor_threads=${Math.max(1, Math.floor(memoryMb / MIB_PER_THREAD))}`,
    '--dir=/data',
  ],
  // requirepass through the environment, so it is not in the process arguments
  adminUser: 'default',
  adminPasswordEnv: 'DFLY_requirepass',
  healthcheck: {
    test: ['CMD-SHELL', 'redis-cli -a "$DFLY_requirepass" --no-auth-warning ping | grep -q PONG'],
    intervalMs: 1000,
    startIntervalMs: 200,
    startPeriodMs: 60_000,
    retries: 3,
  },
  namePattern: NAME,

  provision: async (admin, grant) => {
    checkNames(dragonfly, [grant.user]);
    // checked for its alphabet only: the ACL rule takes it as one argument, never through a parser
    passwordLiteral(grant.password);
    return withAdmin(admin, async (client) => {
      const existed = (await users(client)).includes(grant.user);
      // `resetpass` first, so a changed password replaces the old one instead of joining it
      await client.send('ACL', [
        'SETUSER',
        grant.user,
        'on',
        'resetpass',
        `>${grant.password}`,
        '~*',
        '&*',
        '+@all',
        '-@admin',
        '-@dangerous',
        // after the categories: a later rule wins
        '+keys',
        '+flushdb',
        '+flushall',
        '-client',
      ]);
      return { userCreated: !existed, databasesCreated: [] };
    });
  },

  deprovision: async (admin, grant) => {
    checkNames(dragonfly, [grant.user]);
    await withAdmin(admin, async (client) => {
      if ((await users(client)).includes(grant.user)) {
        await client.send('ACL', ['DELUSER', grant.user]);
      }
    });
  },

  exposedValues: ({ host, port }, { user, password }) => ({
    host,
    port,
    user,
    password,
    database: '',
    url: `redis://${user}:${password}@${host}:${port}`,
  }),
};
