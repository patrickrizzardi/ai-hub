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
 * provision) taken back by its next attach; and Postgres dropping a database a client is connected
 * to. Each throws when what it shows does not hold.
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
      .dropDatabases(admin, { user: `hub_p${at.blog}`, databases: ['smoke_blog'], reserved: [] })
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
    env: {
      host: 'MY_HOST',
      port: 'MY_PORT',
      user: 'MY_USER',
      password: 'MY_PW',
      database: 'MY_DB',
      url: 'MY_URL',
    },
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
    env: {
      host: 'MY_HOST',
      port: 'MY_PORT',
      user: 'MY_USER',
      password: 'MY_PW',
      database: 'MY_DB',
      url: 'MY_URL',
    },
  });
  const row = await ServiceAttachment.findByPk(first.id);
  await ServiceAttachment.destroy({ where: { id: first.id } });
  await Secret.destroy({ where: { id: row?.secretId ?? 0 } });
  const again = await refusalOf(
    attachments.attach(at.userId, at.shop, {
      service: 'mysql',
      version: '8.4',
      databases: ['smoke_shop_orphan'],
      env: {
        host: 'MY_HOST',
        port: 'MY_PORT',
        user: 'MY_USER',
        password: 'MY_PW',
        database: 'MY_DB',
        url: 'MY_URL',
      },
    }),
  );
  log(
    `own orphan smoke_shop_orphan: the project's next attach -> ${again}; the server holds it: ${(await registry.get('mysql').listDatabases(await instances.adminTarget(instanceId))).includes('smoke_shop_orphan')}`,
  );
  if (again !== 'accepted') throw new Error("A project's own orphan refused its retry");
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
    reserved: [],
  });
  await held.close({ timeout: 0 });
  const after = (await postgres.listDatabases(admin)).includes('smoke_drop_probe');
  log(`Postgres drop of a connected database: listed before ${listed}, after ${after}`);
  if (!listed || after) throw new Error('Postgres did not list or drop a connected database');
};

export const failureChecks = async (deps: Deps, where: Where): Promise<void> => {
  await heldLockDrop(deps, where);
  await brokenAttachment(deps, where);
  await ownOrphan(deps, where);
  await postgresDrop(deps, where);
};
