import { SQL } from 'bun';
import Secret from '../server/database/models/Secret';
import ServiceAttachment from '../server/database/models/ServiceAttachment';
import type { Attachments } from '../server/modules/services/attachments';
import type { Instances } from '../server/modules/services/instances';
import { registry } from '../server/modules/services/registry';
import type { RuntimeEnvs } from '../server/modules/services/runtimeEnv';
import type { Attached } from './services-smoke';

/*
 * The failure paths of scripts/services-smoke.ts, against the same real services-host: a drop under
 * another client's table lock giving up within the admin deadline; one project's attachment whose
 * password will not open leaving the shared MySQL running for the other project, reported on the
 * broken project's launch, and still detachable; a project's own orphan (its rows gone after the
 * provision) taken back by its next attach; an orphan of its own that a new name only extends
 * refused as a leftover, and the project's next attach of another name leaving its user none of
 * the orphan's grants; Postgres dropping a database a client is connected to; and an edit that
 * names a database already on the server and fails its drop (madeByAttempt.ts): on Postgres the
 * agent's own database with a row and its scratch database, on MySQL an orphan of the project's own
 * with a row, both kept with their data (and on MySQL its grant). Each throws when what it shows
 * does not hold.
 */

interface Deps {
  instances: Instances;
  attachments: Attachments;
  runtime: RuntimeEnvs;
  log: (line: string) => void;
}

interface Where {
  root: SQL;
  at: Attached;
  mysqlInstanceId: number;
}

const seconds = (since: number): string => `${((Date.now() - since) / 1000).toFixed(1)} s`;

const refusalOf = async (work: Promise<unknown>): Promise<string> =>
  work.then(
    () => 'accepted',
    (error: unknown) => (error as { code?: string }).code ?? String(error),
  );

// The variable names Smoke Shop's MySQL attachments take, apart from its first one's defaults.
const SHOP_ENV = {
  host: 'MY_HOST',
  port: 'MY_PORT',
  user: 'MY_USER',
  password: 'MY_PW',
  database: 'MY_DB',
  url: 'MY_URL',
};

// A client holding a table lock on a database being dropped: the drop gives up within the admin
// deadline (lock_wait_timeout) instead of hanging the project's lock for good.
const heldLockDrop = async (
  { instances, log }: Deps,
  { root, at, mysqlInstanceId: instanceId }: Where,
): Promise<void> => {
  await root.unsafe('CREATE TABLE IF NOT EXISTS `smoke_blog`.`held` (id INT)');
  const admin = await instances.adminTarget(instanceId);
  const holder = new SQL({
    adapter: 'mysql',
    hostname: admin.host,
    port: admin.port,
    username: admin.user,
    password: admin.password,
    max: 1,
    tls: { rejectUnauthorized: false },
  });
  try {
    await holder.unsafe('LOCK TABLES `smoke_blog`.`held` WRITE');
    const since = Date.now();
    const outcome = await registry
      .get('mysql')
      .dropDatabases(admin, {
        user: `hub_p${at.blog}`,
        databases: ['smoke_blog'],
        keep: [],
        reserved: [],
      })
      .then(
        () => 'dropped',
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
    log(`drop under a held table lock: ${outcome} after ${seconds(since)}`);
    if (outcome === 'dropped' || Date.now() - since > 15_000) {
      throw new Error('A drop under a held table lock did not give up within its deadline');
    }
  } finally {
    await holder.unsafe('UNLOCK TABLES').catch(() => undefined);
    await holder.close();
  }
};

// One project's broken attachment on the shared server (its password will not open): the server
// still starts and serves the other project, the broken project's launch says which attachment, and
// it still detaches.
const brokenAttachment = async (
  { instances, attachments, runtime, log }: Deps,
  { at, mysqlInstanceId: instanceId }: Where,
): Promise<void> => {
  const broken = await attachments.attach(at.userId, at.shop, {
    service: 'mysql',
    version: '8.4',
    databases: ['smoke_shop_two'],
    env: SHOP_ENV,
  });
  const row = await ServiceAttachment.findByPk(broken.id);
  await Secret.update(
    { ciphertext: Buffer.from('not a sealed value') },
    { where: { id: row?.secretId ?? 0 } },
  );
  await instances.stop(instanceId).done;
  const started = await instances.ensureRunning(instanceId);
  const blogEnv = await runtime.projectRuntimeEnv(at.blog, { consumer: 'hub', sessionId: null });
  blogEnv.release();
  const asBlog = new SQL(blogEnv.env['DATABASE_URL'] ?? '', { tls: { rejectUnauthorized: false } });
  const [who] = await asBlog<Array<{ who: string }>>`SELECT CURRENT_USER() AS who`;
  await asBlog.close();
  const shopLaunch = await refusalOf(
    runtime.projectRuntimeEnv(at.shop, { consumer: 'hub', sessionId: null }),
  );
  const failure = (await ServiceAttachment.findByPk(broken.id))?.failure ?? null;
  const gone = await attachments.detach(at.userId, broken.id);
  log(
    `broken attachment: MySQL 8.4 ${started.state}; Smoke Blog connects as ${who?.who ?? '?'}; Smoke Shop's launch -> ${shopLaunch}; failure "${failure ?? ''}"; detached ${gone.databases.join(', ')}`,
  );
  if (started.state !== 'running' || shopLaunch !== 'attachmentBroken' || failure === null) {
    throw new Error('A broken attachment stopped the shared server or was not reported');
  }
};

// A crash between an attach's provision and its rows: the project's own user and database are left
// on the server with no rows, and the project's next attach takes them back.
const ownOrphan = async (
  { instances, attachments, log }: Deps,
  { at, mysqlInstanceId: instanceId }: Where,
): Promise<void> => {
  const first = await attachments.attach(at.userId, at.shop, {
    service: 'mysql',
    version: '8.4',
    databases: ['smoke_shop_orphan'],
    env: SHOP_ENV,
  });
  const row = await ServiceAttachment.findByPk(first.id);
  await ServiceAttachment.destroy({ where: { id: first.id } });
  await Secret.destroy({ where: { id: row?.secretId ?? 0 } });
  const again = await refusalOf(
    attachments.attach(at.userId, at.shop, {
      service: 'mysql',
      version: '8.4',
      databases: ['smoke_shop_orphan'],
      env: SHOP_ENV,
    }),
  );
  log(
    `own orphan smoke_shop_orphan: the project's next attach -> ${again}; the server holds it: ${(await registry.get('mysql').listDatabases(await instances.adminTarget(instanceId))).includes('smoke_shop_orphan')}`,
  );
  if (again !== 'accepted') throw new Error("A project's own orphan refused its retry");
};

// The orphan again (the attachment ownOrphan took it back with loses its rows): a new name that only
// extends it is a leftover, not adopted, and an attach of another name revokes what the orphan's
// user held (its database and scratch pattern), so mysql.db grants that user the new names alone.
const orphanGrants = async ({ attachments, log }: Deps, { root, at }: Where): Promise<void> => {
  const [owned] = (await attachments.list(at.userId, at.shop)).filter(
    ({ service }) => service === 'mysql',
  );
  if (owned === undefined) throw new Error('Smoke Shop has no MySQL attachment to orphan');
  const row = await ServiceAttachment.findByPk(owned.id);
  await ServiceAttachment.destroy({ where: { id: owned.id } });
  await Secret.destroy({ where: { id: row?.secretId ?? 0 } });
  const attach = async (database: string): Promise<string> =>
    refusalOf(
      attachments.attach(at.userId, at.shop, {
        service: 'mysql',
        version: '8.4',
        databases: [database],
        env: SHOP_ENV,
      }),
    );
  const extending = await attach('smoke_shop_orphan_t');
  const other = await attach('smoke_store');
  const granted = (
    await root<
      Array<{ db: string }>
    >`SELECT Db AS db FROM mysql.db WHERE User = ${`hub_p${at.shop}`}`
  )
    .map(({ db }) => db)
    .sort();
  log(
    `orphan smoke_shop_orphan: a new smoke_shop_orphan_t -> ${extending}; a new smoke_store -> ${other}; hub_p${at.shop} is granted ${granted.join(', ')}`,
  );
  if (
    extending !== 'databaseNameLeftover' ||
    other !== 'accepted' ||
    granted.join(' ') !== 'smoke\\_store smoke\\_store\\_%'
  ) {
    throw new Error(
      'An orphan was adopted by a name that only extends it, or its grants outlived the attach',
    );
  }
};

// Postgres drops a database a client is still connected to (WITH (FORCE)), and its listing says so.
const postgresDrop = async ({ instances, log }: Deps, { at }: Where): Promise<void> => {
  const pgInstanceId = at.postgresId;
  const admin = await instances.adminTarget(pgInstanceId);
  const postgres = registry.get('postgres');
  const adminSql = new SQL({
    adapter: 'postgres',
    hostname: admin.host,
    port: admin.port,
    username: admin.user,
    password: admin.password,
    database: 'postgres',
    max: 1,
  });
  await adminSql.unsafe('CREATE DATABASE "smoke_drop_probe"');
  await adminSql.close();
  const held = new SQL({
    adapter: 'postgres',
    hostname: admin.host,
    port: admin.port,
    username: admin.user,
    password: admin.password,
    database: 'smoke_drop_probe',
    max: 1,
  });
  await held`SELECT 1`;
  const listed = (await postgres.listDatabases(admin)).includes('smoke_drop_probe');
  await postgres.dropDatabases(admin, {
    user: 'smoke_probe_owner',
    databases: ['smoke_drop_probe'],
    keep: [],
    reserved: [],
  });
  await held.close({ timeout: 0 });
  const after = (await postgres.listDatabases(admin)).includes('smoke_drop_probe');
  log(`Postgres drop of a connected database: listed before ${listed}, after ${after}`);
  if (!listed || after) throw new Error('Postgres did not list or drop a connected database');
};

const expectCode = (what: string, got: string, want: string): void => {
  if (got !== want) throw new Error(`${what}: expected ${want}, got ${got}`);
};

/*
 * On Smoke Shop's own Postgres 18: its agent made smoke_analytics (with a row) and
 * smoke_analytics_t1; an edit names smoke_analytics and removes smoke_pg_doomed, whose drop waits
 * on a lock an admin transaction holds on that database (COMMENT ON DATABASE) and gives up after 5
 * s. The failed edit keeps both of the agent's databases and the row.
 */
const postgresPreexisting = async (
  { instances, attachments, runtime, log }: Deps,
  { at }: Where,
): Promise<void> => {
  const view = (await attachments.list(at.userId, at.shop)).find(
    ({ service }) => service === 'postgres',
  );
  if (view === undefined) throw new Error('No Postgres attachment');
  await attachments.update(at.userId, view.id, { addDatabases: ['smoke_pg_doomed'] });
  const admin = await instances.adminTarget(view.instance.id);
  const asAdmin = (database: string): SQL =>
    new SQL({
      adapter: 'postgres',
      hostname: admin.host,
      port: admin.port,
      username: admin.user,
      password: admin.password,
      database,
      max: 1,
    });
  const launch = await runtime.projectRuntimeEnv(at.shop, { consumer: 'hub', sessionId: null });
  launch.release();
  const asProject = new SQL(launch.env['PG_URL'] ?? '');
  try {
    await asProject.unsafe('CREATE DATABASE "smoke_analytics"');
    await asProject.unsafe('CREATE DATABASE "smoke_analytics_t1"');
  } finally {
    await asProject.close();
  }
  const data = asAdmin('smoke_analytics');
  await data.unsafe('CREATE TABLE "events" (id INT)');
  await data.unsafe('INSERT INTO "events" VALUES (1)');
  await data.close();
  const holder = asAdmin('postgres');
  await holder.unsafe('BEGIN');
  await holder.unsafe(`COMMENT ON DATABASE "smoke_pg_doomed" IS 'held'`);
  const since = Date.now();
  const outcome = await refusalOf(
    attachments.update(at.userId, view.id, {
      addDatabases: ['smoke_analytics'],
      removeDatabases: ['smoke_pg_doomed'],
    }),
  );
  await holder.unsafe('ROLLBACK');
  await holder.close();
  const left = await registry.get('postgres').listDatabases(admin);
  const check = asAdmin('smoke_analytics');
  const [row] = await check<Array<{ n: number }>>`SELECT count(*)::int AS n FROM "events"`;
  await check.close();
  const kept = (await attachments.list(at.userId, at.shop)).find(({ id }) => id === view.id);
  log(
    `Postgres edit over the agent's smoke_analytics, drop held: ${outcome} after ${seconds(since)}; the server keeps ${left
      .filter((name) => name.startsWith('smoke_analytics'))
      .sort()
      .join(
        ', ',
      )}; smoke_analytics rows ${row?.n ?? 0}; the attachment's databases ${kept?.databases.join(', ') ?? '?'}`,
  );
  expectCode('Postgres edit with a held drop', outcome, 'editFailed');
  if (
    !left.includes('smoke_analytics') ||
    !left.includes('smoke_analytics_t1') ||
    row?.n !== 1 ||
    kept?.databases.includes('smoke_analytics') !== false
  ) {
    throw new Error('A failed Postgres edit dropped a database that was on the server before it');
  }
};

/*
 * On the shared MySQL 8.4: smoke_legacy, holding a row, is an orphan of Smoke Shop's own (its user
 * alone is granted it), which an edit of Shop's attachment takes back while it removes
 * smoke_my_doomed, whose drop waits on a table lock another client holds and gives up after 5 s. The
 * failed edit keeps smoke_legacy, its row and the grant.
 */
const mysqlPreexisting = async (
  { instances, attachments, log }: Deps,
  { root, at, mysqlInstanceId }: Where,
): Promise<void> => {
  const view = (await attachments.list(at.userId, at.shop)).find(
    ({ service, version }) => service === 'mysql' && version === '8.4',
  );
  if (view === undefined) throw new Error('No MySQL attachment');
  const user = `hub_p${at.shop}`;
  await attachments.update(at.userId, view.id, { addDatabases: ['smoke_my_doomed'] });
  await root.unsafe('CREATE TABLE `smoke_my_doomed`.`held` (id INT)');
  await root.unsafe('CREATE DATABASE `smoke_legacy`');
  await root.unsafe('CREATE TABLE `smoke_legacy`.`events` (id INT)');
  await root.unsafe('INSERT INTO `smoke_legacy`.`events` VALUES (1)');
  await root.unsafe(`GRANT ALL ON \`smoke\\_legacy\`.* TO '${user}'@'%'`);
  const admin = await instances.adminTarget(mysqlInstanceId);
  const holder = new SQL({
    adapter: 'mysql',
    hostname: admin.host,
    port: admin.port,
    username: admin.user,
    password: admin.password,
    max: 1,
    tls: { rejectUnauthorized: false },
  });
  try {
    await holder.unsafe('LOCK TABLES `smoke_my_doomed`.`held` WRITE');
    const since = Date.now();
    const outcome = await refusalOf(
      attachments.update(at.userId, view.id, {
        addDatabases: ['smoke_legacy'],
        removeDatabases: ['smoke_my_doomed'],
      }),
    );
    await holder.unsafe('UNLOCK TABLES');
    const [row] = await root<
      Array<{ n: number }>
    >`SELECT COUNT(*) AS n FROM \`smoke_legacy\`.\`events\``;
    const grants = (
      await root<Array<{ db: string }>>`SELECT Db AS db FROM mysql.db WHERE User = ${user}`
    ).map(({ db }) => db);
    log(
      `MySQL edit taking back the orphan smoke_legacy, drop held: ${outcome} after ${seconds(since)}; smoke_legacy rows ${Number(row?.n ?? 0)}; ${user} granted ${grants.sort().join(', ')}`,
    );
    expectCode('MySQL edit with a held drop', outcome, 'editFailed');
    if (Number(row?.n ?? 0) !== 1 || !grants.includes('smoke\\_legacy')) {
      throw new Error('A failed MySQL edit dropped or revoked an orphan it took back');
    }
  } finally {
    await holder.unsafe('UNLOCK TABLES').catch(() => undefined);
    await holder.close();
    await root.unsafe('DROP DATABASE IF EXISTS `smoke_legacy`');
  }
};

export const failureChecks = async (deps: Deps, where: Where): Promise<void> => {
  await heldLockDrop(deps, where);
  await brokenAttachment(deps, where);
  await ownOrphan(deps, where);
  await orphanGrants(deps, where);
  await postgresDrop(deps, where);
  await mysqlPreexisting(deps, where);
  await postgresPreexisting(deps, where);
};
