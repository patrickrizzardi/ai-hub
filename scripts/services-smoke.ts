import { RedisClient, SQL } from 'bun';
import { sequelize } from '../server/database/models';
import Project from '../server/database/models/Project';
import ServiceInstance from '../server/database/models/ServiceInstance';
import ServiceSetting from '../server/database/models/ServiceSetting';
import User from '../server/database/models/User';
import { CONTAINER_LABEL, containerName } from '../server/modules/services/containers';
import { createDaemon } from '../server/modules/services/daemon';
import { generatePassword } from '../server/modules/services/definition';
import type { AdminTarget, ProjectGrant } from '../server/modules/services/definition';
import { createInstances } from '../server/modules/services/instances';
import { registry } from '../server/modules/services/registry';
import type { ServiceInstanceView } from '../shared/validation/Services';

// cspell:words nopass REPLICAOF

/*
 * The services' end-to-end proof against a real services-host (compose.yml), not part of
 * `bun run test`. Run it in the server service of a stack whose services-host is up and whose
 * database is migrated:
 *
 *   docker compose up -d services-host server
 *   docker compose exec server bun scripts/services-smoke.ts
 *
 * Through the real daemon client and instance lifecycle it starts Postgres 18, MySQL 8.4, MySQL 5.7
 * (side by side) and Dragonfly at once, each with a generated admin password and its sizing flags,
 * with two concurrent callers on the Postgres start; provisions one project's user (named from the
 * project id, apart from its database) and database on each, twice, to show the second changes
 * nothing; writes a table (a key in Dragonfly) as the project's user, MySQL 8.4 over TLS and 5.7
 * without, and connects to MySQL 8.4 with the exposed URL alone; shows the Dragonfly project user
 * runs a cache's commands, KEYS, the flushes, PUBLISH and a short SUBSCRIBE, and is refused ACL,
 * CONFIG, DEBUG, REPLICAOF, CLIENT (LIST, SETNAME, PAUSE, and KILL of the hub's admin connection)
 * and SHUTDOWN; shows a failing
 * Postgres statement leaves its text (a password in it) out of the server's log, and whether
 * Dragonfly's log names its requirepass; wipes Postgres, MySQL 8.4 and Dragonfly,
 * starts them again and provisions again, to show the user and an empty database come back; and
 * stops everything. It leaves nothing behind: the containers, volumes, instance rows, service
 * settings, project and user it made are removed at the end, pass or fail, and it says how many
 * containers with the hub's label the daemon still holds (none, on a clean run). Exit 0 means all
 * of that held.
 */

const socket = Bun.env['SERVICES_SOCKET'] ?? '/services-sock/docker.sock';
const host = Bun.env['SERVICES_HOST'] ?? 'services-host';
const daemon = createDaemon(socket);
const instances = createInstances({ daemon, registry, host });
const cleanup: Array<() => Promise<void>> = [];

interface Made {
  instance: ServiceInstanceView;
  grant: ProjectGrant;
}

const log = (line: string): void => {
  console.log(line);
};

const seconds = (since: number): string => `${((Date.now() - since) / 1000).toFixed(1)} s`;

const postgresAs = (admin: AdminTarget, grant: ProjectGrant): SQL =>
  new SQL({
    adapter: 'postgres',
    hostname: admin.host,
    port: admin.port,
    username: grant.user,
    password: grant.password,
    database: grant.databases[0] ?? '',
    max: 1,
  });

const mysqlAs = (admin: AdminTarget, grant: ProjectGrant): SQL =>
  new SQL({
    adapter: 'mysql',
    hostname: admin.host,
    port: admin.port,
    username: grant.user,
    password: grant.password,
    database: grant.databases[0] ?? '',
    max: 1,
    ...(registry.get('mysql').clientTls(admin.version)
      ? { tls: { rejectUnauthorized: false } }
      : {}),
  });

const dragonflyAs = async (admin: AdminTarget, grant: ProjectGrant): Promise<RedisClient> => {
  const client = new RedisClient(
    `redis://${grant.user}:${grant.password}@${admin.host}:${admin.port}`,
  );
  await client.connect();
  return client;
};

const tableCount = async (made: Made): Promise<number> => {
  const admin = await instances.adminTarget(made.instance.id);
  const isPostgres = made.instance.service === 'postgres';
  const sql = isPostgres ? postgresAs(admin, made.grant) : mysqlAs(admin, made.grant);
  try {
    const [row] = isPostgres
      ? await sql<Array<{ n: number }>>`
          SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'`
      : await sql<Array<{ n: number }>>`
          SELECT count(*) AS n FROM information_schema.tables WHERE table_schema = 'smoke_app'`;
    return Number(row?.n ?? -1);
  } finally {
    await sql.close();
  }
};

// A user and a project of their own, and the three services switched on with these versions.
const prepare = async (): Promise<number> => {
  const user = await User.create({
    email: `services-smoke-${crypto.randomUUID()}@smoke.local`,
    password: 'unused',
    name: 'services smoke',
  });
  const project = await Project.create({
    userId: user.id,
    name: 'services smoke',
    githubUrl: null,
    workspacePath: `/workspaces/services-smoke-${crypto.randomUUID()}`,
  });
  cleanup.push(async () => {
    await project.destroy();
    await user.destroy();
  });
  const settings: Array<[string, Array<string>]> = [
    ['postgres', ['18']],
    ['mysql', ['8.4', '5.7']],
    ['dragonfly', ['1.38.0']],
  ];
  for (const [service, allowedVersions] of settings) {
    await ServiceSetting.upsert({ service, enabled: true, allowedVersions, updatedAt: new Date() });
  }
  cleanup.push(async () => {
    await ServiceSetting.destroy({ where: { service: settings.map(([service]) => service) } });
  });
  return project.id;
};

const makeInstances = async (projectId: number): Promise<Array<Made>> => {
  const requests = [
    { service: 'postgres', version: '18', projectId },
    { service: 'mysql', version: '8.4', projectId: null },
    { service: 'mysql', version: '5.7', projectId: null },
    { service: 'dragonfly', version: '1.38.0', projectId },
  ];
  const made: Array<Made> = [];
  for (const request of requests) {
    const instance = await instances.findOrCreate(request);
    const databases = instance.service === 'dragonfly' ? [] : ['smoke_app'];
    made.push({
      instance,
      grant: { user: `smoke_p${projectId}`, password: generatePassword(), databases, reserved: [] },
    });
    log(
      `instance ${instance.id}: ${instance.service} ${instance.version} on port ${instance.port}`,
    );
  }
  cleanup.push(async () => {
    for (const { instance } of made) {
      await instances.wipe(instance.id).done.catch((error: unknown) => {
        log(`cleanup: wiping instance ${instance.id} failed: ${String(error)}`);
      });
    }
    await ServiceInstance.destroy({ where: { id: made.map(({ instance }) => instance.id) } });
  });
  return made;
};

const startAll = async (made: Array<Made>): Promise<void> => {
  const began = Date.now();
  await Promise.all(
    made.map(async ({ instance }, index) => {
      // the first gets a second caller at the same moment, which shares its start
      const callers = index === 0 ? 2 : 1;
      const views = await Promise.all(
        Array.from({ length: callers }, async () => instances.ensureRunning(instance.id)),
      );
      log(
        `started ${instance.service} ${instance.version}: ${views.map((v) => v.state).join(' and ')} after ${seconds(began)}${callers === 2 ? ' (two concurrent callers)' : ''}`,
      );
    }),
  );
  for (const { instance } of made) {
    const row = await ServiceInstance.findByPk(instance.id);
    const container = row === null ? null : await daemon.inspectContainer(containerName(row));
    const definition = registry.get(instance.service);
    const password = container?.env[definition.adminPasswordEnv] ?? '';
    log(
      `${instance.service} ${instance.version}: command ${JSON.stringify(definition.command(definition.memoryMb))}, generated admin password of ${password.length} characters`,
    );
  }
};

const provisionTwice = async (label: string, made: Array<Made>): Promise<void> => {
  for (const { instance, grant } of made) {
    const admin = await instances.adminTarget(instance.id);
    const definition = registry.get(instance.service);
    for (const pass of ['first', 'second']) {
      const report = await definition.provision(admin, grant);
      log(
        `${label} provision (${pass}) ${instance.service} ${instance.version}: user ${report.userCreated ? 'created' : 'existed'}, databases created ${JSON.stringify(report.databasesCreated)}`,
      );
    }
  }
};

const writeAsProject = async ({ instance, grant }: Made): Promise<void> => {
  const admin = await instances.adminTarget(instance.id);
  if (instance.service === 'dragonfly') {
    const client = await dragonflyAs(admin, grant);
    await client.set('smoke', '1');
    log(
      `dragonfly as the project user: SET smoke, GET smoke -> ${String(await client.get('smoke'))}`,
    );
    client.close();
    return;
  }
  if (instance.service === 'postgres') {
    const sql = postgresAs(admin, grant);
    await sql`CREATE TABLE IF NOT EXISTS t (id int PRIMARY KEY)`;
    const [row] = await sql<Array<{ version: string }>>`SELECT version() AS version`;
    await sql.close();
    log(`postgres as the project user: table made; ${row?.version.split(' on ')[0] ?? ''}`);
    return;
  }
  const sql = mysqlAs(admin, grant);
  await sql`CREATE TABLE IF NOT EXISTS t (id int PRIMARY KEY)`;
  const [row] = await sql<Array<{ version: string; cipher: string | null }>>`
    SELECT @@version AS version, (SELECT variable_value FROM performance_schema.session_status
                                   WHERE variable_name = 'Ssl_cipher') AS cipher`;
  await sql.close();
  log(
    `mysql ${instance.version} as the project user: table made; server ${row?.version ?? ''}; TLS cipher ${row?.cipher === '' || row?.cipher === null ? 'none' : String(row?.cipher)}`,
  );
};

// A short SUBSCRIBE as the project user, and a PUBLISH to it from another of its connections.
const dragonflyPubSub = async (
  admin: AdminTarget,
  grant: ProjectGrant,
  client: RedisClient,
): Promise<string> => {
  const subscriber = await dragonflyAs(admin, grant);
  try {
    const received = new Promise<string>((resolve) => {
      subscriber
        .subscribe('smoke-channel', (message: string) => {
          resolve(`received ${JSON.stringify(message)}`);
        })
        .catch((error: unknown) => {
          resolve(`SUBSCRIBE refused (${error instanceof Error ? error.message : String(error)})`);
        });
    });
    await Bun.sleep(200);
    const published = await client.send('PUBLISH', ['smoke-channel', 'hello']).then(
      (value: unknown) => `PUBLISH ok ${JSON.stringify(value)}`,
      (error: unknown) =>
        `PUBLISH refused (${error instanceof Error ? error.message : String(error)})`,
    );
    const got = await Promise.race([received, Bun.sleep(2000).then(() => 'nothing in 2 s')]);
    return `${published}; SUBSCRIBE ${got}`;
  } finally {
    subscriber.close();
  }
};

const dragonflyCommands = async ({ instance, grant }: Made): Promise<void> => {
  const admin = await instances.adminTarget(instance.id);
  const client = await dragonflyAs(admin, grant);
  // a connection of the hub's admin, for the project user to try to end
  const hub = new RedisClient(
    `redis://${admin.user}:${encodeURIComponent(admin.password)}@${admin.host}:${admin.port}`,
  );
  await hub.connect();
  const hubId = String(await hub.send('CLIENT', ['ID']));
  const answer = async (command: string, args: Array<string>): Promise<string> =>
    client.send(command, args).then(
      (value: unknown) => `ok ${JSON.stringify(value)}`,
      (error: unknown) => `refused (${error instanceof Error ? error.message : String(error)})`,
    );
  try {
    for (const [command, ...args] of [
      ['SET', 'k', '1'],
      ['INCR', 'k'],
      ['EXPIRE', 'k', '60'],
      ['GET', 'k'],
      ['SCAN', '0'],
      ['KEYS', '*'],
      ['FLUSHDB'],
      ['FLUSHALL'],
      ['ACL', 'SETUSER', 'default', 'nopass'],
      ['ACL', 'WHOAMI'],
      ['CONFIG', 'SET', 'maxmemory', '1mb'],
      ['DEBUG', 'SLEEP', '0'],
      ['REPLICAOF', 'NO', 'ONE'],
      ['INFO', 'server'],
      ['EVAL', "return redis.call('GET', 'undeclared')", '0'],
      ['CLIENT', 'LIST'],
      ['CLIENT', 'SETNAME', 'smoke'],
      ['CLIENT', 'PAUSE', '10'],
      ['CLIENT', 'KILL', 'ID', hubId],
      ['SHUTDOWN', 'NOSAVE'],
    ] as Array<[string, ...Array<string>]>) {
      const shown =
        command === 'CLIENT' && args[0] === 'KILL'
          ? 'CLIENT KILL ID <the hub admin connection>'
          : [command, ...args].join(' ');
      log(`dragonfly as the project user: ${shown} -> ${await answer(command, args)}`);
    }
    log(`dragonfly as the project user: ${await dragonflyPubSub(admin, grant, client)}`);
  } finally {
    client.close();
    hub.close();
  }
  const row = await ServiceInstance.findByPk(instance.id);
  const name = row === null ? '' : containerName(row);
  const container = await daemon.inspectContainer(name);
  const requirepass = container?.env['DFLY_requirepass'] ?? '';
  const lines = await daemon.logsTail(name, 500);
  log(
    `dragonfly log: ${lines.length} lines, requirepass ${requirepass !== '' && lines.some((line) => line.includes(requirepass)) ? 'APPEARS' : 'does not appear'}`,
  );
};

const postgresLog = async ({ instance }: Made): Promise<void> => {
  const admin = await instances.adminTarget(instance.id);
  const marker = generatePassword();
  const sql = new SQL({
    adapter: 'postgres',
    hostname: admin.host,
    port: admin.port,
    username: admin.user,
    password: admin.password,
    database: 'postgres',
    max: 1,
  });
  const failed = await sql.unsafe(`ALTER ROLE "smoke_absent" PASSWORD '${marker}'`).then(
    () => 'ran',
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
  await sql.close();
  const row = await ServiceInstance.findByPk(instance.id);
  const lines = await daemon.logsTail(row === null ? '' : containerName(row), 200);
  log(
    `postgres: a failing ALTER ROLE (${failed}); its password ${lines.some((line) => line.includes(marker)) ? 'APPEARS' : 'does not appear'} in the server's last ${lines.length} log lines`,
  );
};

const mysqlByUrl = async ({ instance, grant }: Made): Promise<void> => {
  const admin = await instances.adminTarget(instance.id);
  const { url } = registry
    .get('mysql')
    .exposedValues(
      { host: admin.host, port: admin.port, version: instance.version },
      { user: grant.user, password: grant.password, database: grant.databases[0] ?? '' },
    );
  const sql = new SQL(url);
  try {
    const [row] = await sql<Array<{ cipher: string | null }>>`
      SELECT (SELECT variable_value FROM performance_schema.session_status
               WHERE variable_name = 'Ssl_cipher') AS cipher`;
    log(
      `mysql ${instance.version} by its exposed URL (${url.replace(grant.password, '***')}): connected, TLS cipher ${row?.cipher === '' || row?.cipher === null ? 'none' : String(row?.cipher)}`,
    );
  } finally {
    await sql.close();
  }
};

const wipeAndRestart = async (made: Array<Made>): Promise<void> => {
  for (const { instance } of made) {
    const view = await instances.wipe(instance.id).done;
    log(`wiped instance ${instance.id} (${instance.service} ${instance.version}): ${view.state}`);
  }
  for (const { instance } of made) {
    const at = Date.now();
    const view = await instances.ensureRunning(instance.id);
    log(
      `after wipe, started ${view.service} ${view.version}: ${view.state} after ${seconds(at)}, port ${view.port}`,
    );
  }
  await provisionTwice('after wipe:', made);
  for (const entry of made) {
    if (entry.instance.service === 'dragonfly') {
      const client = await dragonflyAs(await instances.adminTarget(entry.instance.id), entry.grant);
      log(`after wipe: dragonfly GET smoke -> ${String(await client.get('smoke'))}`);
      client.close();
    } else {
      log(
        `after wipe: ${entry.instance.service} ${entry.instance.version} project tables ${await tableCount(entry)}`,
      );
    }
  }
};

const run = async (): Promise<void> => {
  await daemon.ping();
  log(`daemon: answered on ${socket}`);
  const made = await makeInstances(await prepare());
  await startAll(made);
  await provisionTwice('before wipe:', made);
  for (const entry of made) await writeAsProject(entry);
  for (const entry of made) {
    if (entry.instance.service === 'dragonfly') await dragonflyCommands(entry);
    if (entry.instance.service === 'postgres') await postgresLog(entry);
    if (entry.instance.service === 'mysql' && entry.instance.version === '8.4') {
      await mysqlByUrl(entry);
    }
  }
  await wipeAndRestart(made.filter(({ instance }) => instance.version !== '5.7'));
  for (const { instance } of made) {
    const view = await instances.stop(instance.id).done;
    log(`stopped ${view.service} ${view.version}: ${view.state}`);
  }
};

let failed = false;
try {
  await run();
} catch (error) {
  failed = true;
  console.error('services smoke FAILED:', error);
}
for (const step of cleanup.reverse()) {
  await step().catch((error: unknown) => {
    console.error('cleanup step failed:', error);
  });
}
instances.close();
const left = await daemon.listContainers(CONTAINER_LABEL);
log(
  `daemon: ${left.length} container(s) with the hub's label left${left.length === 0 ? '' : `: ${left.map((c) => c.name).join(', ')}`}`,
);
await sequelize.close();
log(failed ? 'services smoke: FAILED' : 'services smoke: passed');
process.exit(failed || left.length > 0 ? 1 : 0);
