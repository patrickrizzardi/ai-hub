import { SQL } from 'bun';
import type { Attachments } from '../server/modules/services/attachments';
import type { Instances } from '../server/modules/services/instances';
import { registry } from '../server/modules/services/registry';
import type { RuntimeEnvs } from '../server/modules/services/runtimeEnv';
import type { Attached } from './services-smoke';

/*
 * Removing one database from an attachment (PATCH removeDatabases, attachmentEdit.ts) in
 * scripts/services-smoke.ts, against the same real services-host. On Smoke Shop's own MySQL 8.4:
 * Smoke Shop adds smoke_extra, the server gets its scratch database, and the user a session copy's
 * grants whose database its agent already dropped; the first database and a database a variable
 * carries are refused, then the removal drops smoke_extra and its scratch database, revokes every
 * grant of the project user on those names and on the session copy's, and leaves Smoke Shop's
 * first. On Smoke Shop's own Postgres 18, which lets one attachment hold a name and one that
 * extends it: the removal is refused while a launch holds the instance, then drops the added
 * smoke_pg_extra and the scratch database made under that database's own role, and keeps
 * smoke_pg_extra_test (the attachment's, extending it) with its own scratch database, and one the
 * admin made under a name that extends it; then removing an added `smoke` keeps smoke_shop, the
 * attachment's first database, which extends it. Each throws when what it shows does not hold.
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

const refusalOf = async (work: Promise<unknown>): Promise<string> =>
  work.then(
    () => 'accepted',
    (error: unknown) => (error as { code?: string }).code ?? String(error),
  );

const expectCode = (what: string, got: string, want: string): void => {
  if (got !== want) throw new Error(`${what}: expected ${want}, got ${got}`);
};

const mysqlRemove = async (
  { instances, attachments, log }: Deps,
  { root, at, mysqlInstanceId }: Where,
): Promise<void> => {
  const user = `hub_p${at.shop}`;
  const grants = async (): Promise<Array<string>> =>
    (await root<Array<{ db: string }>>`SELECT Db AS db FROM mysql.db WHERE User = ${user}`).map(
      ({ db }) => db,
    );
  const added = await attachments.update(at.userId, at.mysqlId, {
    addDatabases: ['smoke_extra'],
    add: [{ envName: 'EXTRA_URL', carries: 'url', database: 'smoke_extra', label: 'Extra' }],
  });
  await root.unsafe('CREATE DATABASE IF NOT EXISTS `smoke_extra_t1`');
  // a session copy's grants, as provisioning makes them, whose database its agent dropped
  for (const pattern of ['smoke\\_extra\\_s0123456789ab', 'smoke\\_extra\\_s0123456789ab\\_%']) {
    await root.unsafe(`GRANT ALL ON \`${pattern}\`.* TO '${user}'@'%'`);
  }
  log(
    `MySQL remove: ${added.databases.join(', ')} attached; ${user} granted ${(await grants()).sort().join(', ')}`,
  );
  const extra = added.env.find(({ envName }) => envName === 'EXTRA_URL')?.id ?? 0;
  expectCode(
    'MySQL removing the first database',
    await refusalOf(attachments.update(at.userId, at.mysqlId, { removeDatabases: ['smoke_shop'] })),
    'databaseFixed',
  );
  expectCode(
    'MySQL removing a carried database',
    await refusalOf(
      attachments.update(at.userId, at.mysqlId, { removeDatabases: ['smoke_extra'] }),
    ),
    'databaseCarried',
  );
  const result = await attachments.update(at.userId, at.mysqlId, {
    remove: [extra],
    removeDatabases: ['smoke_extra'],
  });
  const left = await registry
    .get('mysql')
    .listDatabases(await instances.adminTarget(mysqlInstanceId));
  const kept = await grants();
  log(
    `MySQL remove smoke_extra: dropped ${[...result.dropped].sort().join(', ')}; the server keeps ${left
      .filter((name) => name.startsWith('smoke_'))
      .sort()
      .join(', ')}; ${user} granted ${kept.sort().join(', ')}`,
  );
  if (
    left.includes('smoke_extra') ||
    left.includes('smoke_extra_t1') ||
    !left.includes('smoke_shop') ||
    kept.some((db) => db.startsWith('smoke\\_extra')) ||
    !kept.includes('smoke\\_shop')
  ) {
    throw new Error('Removing a MySQL database dropped or kept the wrong databases or grants');
  }
};

const postgresRemove = async (
  { instances, attachments, runtime, log }: Deps,
  { at }: Pick<Where, 'at'>,
): Promise<void> => {
  const view = (await attachments.list(at.userId, at.shop)).find(
    ({ service }) => service === 'postgres',
  );
  if (view === undefined) throw new Error('No Postgres attachment');
  await attachments.update(at.userId, view.id, {
    addDatabases: ['smoke_pg_extra', 'smoke_pg_extra_test'],
  });
  const admin = await instances.adminTarget(view.instance.id);
  const asAdmin = new SQL({
    adapter: 'postgres',
    hostname: admin.host,
    port: admin.port,
    username: admin.user,
    password: admin.password,
    database: 'postgres',
    max: 1,
  });
  const launch = await runtime.projectRuntimeEnv(at.shop, { consumer: 'hub', sessionId: null });
  try {
    for (const [base, scratch] of [
      ['smoke_pg_extra', 'smoke_pg_extra_t1'],
      ['smoke_pg_extra_test', 'smoke_pg_extra_test_t1'],
    ] as const) {
      const [owner] = await asAdmin<Array<{ owner: string }>>`
        SELECT r.rolname AS owner FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba
         WHERE d.datname = ${base}`;
      if (owner === undefined) throw new Error(`Postgres has no database ${base}`);
      await asAdmin.unsafe(`CREATE DATABASE "${scratch}" OWNER "${owner.owner}"`);
    }
    await asAdmin.unsafe('CREATE DATABASE "smoke_pg_extra_admin"');
    expectCode(
      'Postgres removing while a launch holds the instance',
      await refusalOf(
        attachments.update(at.userId, view.id, { removeDatabases: ['smoke_pg_extra'] }),
      ),
      'attachmentInUse',
    );
  } finally {
    launch.release();
  }
  try {
    const result = await attachments.update(at.userId, view.id, {
      removeDatabases: ['smoke_pg_extra'],
    });
    const left = await registry.get('postgres').listDatabases(admin);
    log(
      `Postgres remove smoke_pg_extra: dropped ${[...result.dropped].sort().join(', ')}; the server keeps ${left
        .filter((name) => name.startsWith('smoke_'))
        .sort()
        .join(', ')}`,
    );
    if (
      left.includes('smoke_pg_extra') ||
      left.includes('smoke_pg_extra_t1') ||
      !left.includes('smoke_pg_extra_test') ||
      !left.includes('smoke_pg_extra_test_t1') ||
      !left.includes('smoke_pg_extra_admin') ||
      !left.includes(view.databases[0] ?? '')
    ) {
      throw new Error('Removing a Postgres database dropped or kept the wrong databases');
    }
    // a name the first database extends: its removal must not take the first for a scratch one
    await attachments.update(at.userId, view.id, { addDatabases: ['smoke'] });
    const prefix = await attachments.update(at.userId, view.id, { removeDatabases: ['smoke'] });
    const after = await registry.get('postgres').listDatabases(admin);
    log(
      `Postgres remove smoke beside ${view.databases[0] ?? ''}: dropped ${[...prefix.dropped].sort().join(', ')}; the server keeps ${after
        .filter((name) => name.startsWith('smoke'))
        .sort()
        .join(', ')}`,
    );
    if (
      prefix.dropped.join() !== 'smoke' ||
      !after.includes(view.databases[0] ?? '') ||
      !after.includes('smoke_pg_extra_test')
    ) {
      throw new Error('Removing a name the first database extends dropped the wrong databases');
    }
  } finally {
    await asAdmin.unsafe('DROP DATABASE IF EXISTS "smoke_pg_extra_admin" WITH (FORCE)');
    await asAdmin.close();
  }
};

export const removeDatabaseChecks = async (deps: Deps, where: Where): Promise<void> => {
  await mysqlRemove(deps, where);
  await postgresRemove(deps, where);
};
