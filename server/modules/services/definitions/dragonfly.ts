import { RedisClient } from 'bun';
import { adminDeadline, checkNames, passwordLiteral, STARTING_CEILING_MS } from '../definition';
import type { AdminTarget, ServiceDefinition } from '../definition';

// cspell:words nopass REPLICAOF

/*
 * Dragonfly (the Redis protocol), one container per project, so nothing a project's user does
 * reaches another project. It has no databases to create: provision makes the
 * project's ACL user, with every command on every key and every pub/sub channel except the @admin
 * and @dangerous categories, so the user cannot change the ACL (and lock the hub out with
 * `ACL SETUSER default nopass`), the server's configuration, replication or its life (CONFIG,
 * SHUTDOWN, DEBUG, REPLICAOF). @dangerous also holds KEYS, FLUSHDB and FLUSHALL, which are given
 * back one by one: test suites flush between tests, the instance belongs to one project, and none
 * of the three can reach the hub's access to it. INFO is in @dangerous and is given back too:
 * BullMQ reads the server version and eviction policy with it. CLIENT is in neither category and
 * stays open: Dragonfly takes no rule for one subcommand (`+client|setname` is refused), so taking
 * out CLIENT KILL and PAUSE would take out SETNAME and SETINFO too, which breaks the libraries that
 * name their connection on purpose (redis-py `client_name`, go-redis `ClientName`, ioredis and
 * BullMQ's QueueEvents). What it leaves is an agent that can kill or pause its own project's
 * instance, which it can already empty with FLUSHALL; it cannot reach another project's instance
 * or change the ACL, the configuration or the server's life. Channels are open (`&*`), since test
 * suites use pub/sub and every channel is the project's own. Lua scripts may touch keys they did not
 * declare (`allow-undeclared-keys`, the Redis behaviour); without it BullMQ and every script-based
 * library fails, and the instance has one tenant. All of this is checked against Dragonfly 1.38 by
 * scripts/services-smoke.ts, and the client libraries by a probe of ioredis, node-redis, BullMQ,
 * redis-py, Bun's client and go-redis (`git log --grep=dragonfly-acl`). Dragonfly
 * keeps ACL users in memory only, so the user is gone after every restart, and provision, which runs
 * on every start, makes it again (instances.ts runs the start hooks again after a restart the hub
 * did not make). The admin is the default user with the instance's requirepass, and the project's
 * admin variables carry it (REDIS_ADMIN_USER is `default`): with it an agent can change the ACL,
 * the configuration and the server's life, its own instance's only.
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
  const run = async (): Promise<T> => {
    // with the offline queue off, a command sent before the connection is up fails at once
    await client.connect();
    return work(client);
  };
  try {
    return await adminDeadline('Dragonfly', run(), async () => {
      client.close();
      return Promise.resolve();
    });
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
  // docker.dragonflydb.io is a name for GitHub's registry: its /v2/ answers 307 to ghcr.io, whose
  // token realm is ghcr.io/token (checked against both: git log --grep=services-registry)
  imageRegistry: {
    url: 'https://ghcr.io',
    label: 'GitHub Container Registry',
    repository: 'dragonflydb/dragonfly',
    authHosts: ['ghcr.io'],
  },
  // versions are written as released (1.38.0); the repository tags them v1.38.0
  tagOf: (version) => `v${version.replace(/^v/, '')}`,
  defaultVersions: ['1.38.0'],
  containerPort: 6379,
  dataPath: () => '/data',
  clientTls: () => false,
  memoryMb: 256,
  command: (memoryMb) => [
    `--maxmemory=${memoryMb}mb`,
    `--proactor_threads=${Math.max(1, Math.floor(memoryMb / MIB_PER_THREAD))}`,
    '--dir=/data',
    '--default_lua_flags=allow-undeclared-keys',
  ],
  // requirepass through the environment, so it is not in the process arguments
  adminUser: 'default',
  adminPasswordEnv: 'DFLY_requirepass',
  healthcheck: {
    test: ['CMD-SHELL', 'redis-cli -a "$DFLY_requirepass" --no-auth-warning ping | grep -q PONG'],
    intervalMs: 1000,
    startIntervalMs: 200,
    startPeriodMs: STARTING_CEILING_MS,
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
        '+info',
      ]);
      return { userCreated: !existed, databasesCreated: [] };
    });
  },

  // no databases and no grants: only whether the user exists
  snapshot: async (admin, user) => {
    checkNames(dragonfly, [user]);
    return withAdmin(admin, async (client) => ({
      databases: [],
      userExists: (await users(client)).includes(user),
      grants: [],
    }));
  },

  revert: async (admin, reversal) => {
    checkNames(dragonfly, [reversal.user]);
    if (!reversal.dropUser) return;
    await withAdmin(admin, async (client) => {
      if ((await users(client)).includes(reversal.user)) {
        await client.send('ACL', ['DELUSER', reversal.user]);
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

  // no databases: the instance and its keys are the project's own
  dropDatabases: async () => Promise.resolve([]),
  listDatabases: async () => Promise.resolve([]),
  hasDatabases: false,
  namesCollide: (a, b) => a === b,
  // the approved mockup's three (ProjectCredentials), whose URL carries the user and the password,
  // and the instance's admin
  defaultEnv: [
    { carries: 'url', envName: 'REDIS_URL' },
    { carries: 'host', envName: 'REDIS_HOST' },
    { carries: 'port', envName: 'REDIS_PORT' },
    { carries: 'adminUser', envName: 'REDIS_ADMIN_USER' },
    { carries: 'adminPassword', envName: 'REDIS_ADMIN_PASSWORD' },
  ],
  notes: () => ["BullMQ's QueueEvents needs its ioredis connection made with `protocol: 2`."],
};
