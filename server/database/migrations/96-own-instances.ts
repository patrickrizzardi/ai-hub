import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Every service runs one instance per project (docs/services.md; server/modules/services/), and
 * every attachment carries its instance's admin as two variables. MySQL was one shared instance per
 * version; from here it is like Postgres and Dragonfly, one container per project and version.
 *
 *  - Each MySQL attachment on a shared instance (instanceProjectId 0) gets an instance of its own
 *    project: a new serviceInstances row, stopped, on the lowest free port of the hub's range
 *    (20000-29999, instances.ts), unless the project already has one of that version. The
 *    attachment's instanceId and instanceProjectId, and its databases' instanceId, move to it. No
 *    data moves: services are for testing only, and the next start makes the project's users and
 *    empty databases on the new instance (the start hook), which the project's own migrations fill.
 *  - The shared rows stay, with no attachment and no project: the hub's start retires each one
 *    (modules/services/reconcile.ts), removing its container, then its data volume, then its row.
 *    The migration cannot reach the services daemon, and a row deleted here would leave its
 *    container and volume in the daemon with no row naming them.
 *  - serviceAttachments_instanceProject_check becomes instanceProjectId = projectId, so no
 *    attachment can point at an instance that is not its own project's again.
 *  - serviceEnvEntries takes two more value kinds, adminUser and adminPassword, and every
 *    attachment gets them as default variables: DB_ADMIN_USER and DB_ADMIN_PASSWORD (Postgres and
 *    MySQL), REDIS_ADMIN_USER and REDIS_ADMIN_PASSWORD (Dragonfly). A name the project already
 *    gives a variable (a typed secret's, another attachment's, or one an earlier attachment took in
 *    this migration) is suffixed with the attachment's id (DB_ADMIN_USER_12); the owner can rename it.
 *
 * Deploy order: stop the hub, migrate, start the new hub, whose reconcile retires the shared
 * instances once its services daemon answers. The up takes an ACCESS EXCLUSIVE lock on the four
 * service tables and waits at most 10 s for it (lock_timeout). They are small: one row per
 * instance, attachment, database and variable.
 *
 * The down refuses while any per-project MySQL instance is not stopped (its container would run
 * with no row the older code reads; stop it with POST /api/v1/service-instances/:id/stop first),
 * and while two projects' MySQL attachments of one version name the same database (a shared server
 * holds a name once; remove one first). Otherwise it moves every MySQL attachment of a version
 * onto that version's shared row (a retired one reconcile has not removed yet, or a new one on the
 * lowest free port), deletes the per-project MySQL rows, the admin variables and their kinds, and
 * puts the check back. It prints each per-project MySQL container and volume it leaves in the
 * daemon, which no row names afterwards (migration 75's header says how to remove them).
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

const rows = async <T extends object>(
  transaction: Transaction,
  sql: string,
  replacements: Record<string, unknown> = {},
): Promise<Array<T>> =>
  sequelize.query<T>(sql, { type: QueryTypes.SELECT, transaction, replacements });

const PORTS = { min: 20_000, max: 29_999 };

// The lowest port of the hub's range no instance holds.
const freePort = async (transaction: Transaction): Promise<number> => {
  const [free] = await rows<{ port: number | null }>(
    transaction,
    `SELECT min(p)::int AS "port" FROM generate_series(:min, :max) AS p
      WHERE p NOT IN (SELECT "port" FROM "serviceInstances")`,
    PORTS,
  );
  if (free?.port === null || free?.port === undefined) {
    throw new Error('Cannot run migration 96: every service port from 20000 to 29999 is taken');
  }
  return free.port;
};

// Points an attachment, and its databases, at another instance.
const moveAttachment = async (
  transaction: Transaction,
  {
    id,
    instanceId,
    instanceProjectId,
  }: { id: number; instanceId: number; instanceProjectId: number },
): Promise<void> => {
  await sequelize.query(
    `UPDATE "serviceAttachments" SET "instanceId" = :instanceId, "instanceProjectId" = :instanceProjectId
      WHERE "id" = :id`,
    { transaction, replacements: { id, instanceId, instanceProjectId } },
  );
  await sequelize.query(
    `UPDATE "serviceDatabases" SET "instanceId" = :instanceId WHERE "attachmentId" = :id`,
    { transaction, replacements: { id, instanceId } },
  );
};

// The database's key from a database row to its attachment, which a move rewrites on both sides.
const DATABASES_FKEY = `CONSTRAINT "serviceDatabases_attachment_fkey" FOREIGN KEY ("attachmentId", "instanceId")
  REFERENCES "serviceAttachments" ("id", "instanceId") ON DELETE CASCADE`;

const KINDS_BEFORE = `'host', 'port', 'user', 'password', 'database', 'url'`;
const KINDS_AFTER = `${KINDS_BEFORE}, 'adminUser', 'adminPassword'`;

// The admin variables' default names, by service; every other service has databases.
const ADMIN_NAMES: Record<string, { adminUser: string; adminPassword: string }> = {
  dragonfly: { adminUser: 'REDIS_ADMIN_USER', adminPassword: 'REDIS_ADMIN_PASSWORD' },
};
const DATABASE_ADMIN_NAMES = { adminUser: 'DB_ADMIN_USER', adminPassword: 'DB_ADMIN_PASSWORD' };

const lock = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `SET LOCAL lock_timeout = '10s'`);
  await run(
    transaction,
    `LOCK TABLE "serviceInstances", "serviceAttachments", "serviceDatabases", "serviceEnvEntries"
       IN ACCESS EXCLUSIVE MODE`,
  );
};

const giveOwnInstances = async (transaction: Transaction): Promise<void> => {
  const shared = await rows<{
    id: number;
    projectId: number;
    service: string;
    version: string;
  }>(
    transaction,
    `SELECT "id"::int AS "id", "projectId"::int AS "projectId", "service", "version"
       FROM "serviceAttachments" WHERE "instanceProjectId" = 0 ORDER BY "id"`,
  );
  if (shared.length === 0) return;
  await run(
    transaction,
    `ALTER TABLE "serviceDatabases" DROP CONSTRAINT "serviceDatabases_attachment_fkey"`,
  );
  for (const attachment of shared) {
    const [existing] = await rows<{ id: number }>(
      transaction,
      `SELECT "id"::int AS "id" FROM "serviceInstances"
        WHERE "service" = :service AND "version" = :version AND "projectId" = :projectId`,
      attachment,
    );
    const instanceId =
      existing?.id ??
      (
        await rows<{ id: number }>(
          transaction,
          `INSERT INTO "serviceInstances" ("service", "version", "projectId", "port")
           VALUES (:service, :version, :projectId, :port) RETURNING "id"::int AS "id"`,
          { ...attachment, port: await freePort(transaction) },
        )
      )[0]?.id;
    if (instanceId === undefined) throw new Error('Migration 96 made no instance');
    await moveAttachment(transaction, {
      id: attachment.id,
      instanceId,
      instanceProjectId: attachment.projectId,
    });
  }
  await run(transaction, `ALTER TABLE "serviceDatabases" ADD ${DATABASES_FKEY}`);
};

// Every attachment's two admin variables, each named by its default unless the project has it.
const addAdminVariables = async (transaction: Transaction): Promise<void> => {
  const attachments = await rows<{ id: number; projectId: number; service: string }>(
    transaction,
    `SELECT "id"::int AS "id", "projectId"::int AS "projectId", "service"
       FROM "serviceAttachments" ORDER BY "id"`,
  );
  const taken = new Map<number, Set<string>>();
  for (const { projectId, envName } of await rows<{ projectId: number; envName: string }>(
    transaction,
    `SELECT "projectId"::int AS "projectId", "envName" FROM "serviceEnvEntries"
     UNION SELECT "projectId"::int, "envName" FROM "secrets"
      WHERE "kind" = 'project' AND "envName" IS NOT NULL`,
  )) {
    taken.set(projectId, (taken.get(projectId) ?? new Set()).add(envName));
  }
  for (const { id, projectId, service } of attachments) {
    const names = taken.get(projectId) ?? new Set<string>();
    taken.set(projectId, names);
    const defaults = ADMIN_NAMES[service] ?? DATABASE_ADMIN_NAMES;
    for (const carries of ['adminUser', 'adminPassword'] as const) {
      const envName = names.has(defaults[carries])
        ? `${defaults[carries]}_${id}`
        : defaults[carries];
      names.add(envName);
      await sequelize.query(
        `INSERT INTO "serviceEnvEntries" ("attachmentId", "projectId", "envName", "carries", "isDefault")
         VALUES (:id, :projectId, :envName, :carries, true)`,
        { transaction, replacements: { id, projectId, envName, carries } },
      );
    }
  }
};

export const up = async (transaction: Transaction): Promise<void> => {
  await lock(transaction);
  await giveOwnInstances(transaction);
  // the moves leave the deferred instance key's checks pending, and a table with pending checks
  // cannot be altered: they run now (each moved attachment's instance exists)
  await run(transaction, 'SET CONSTRAINTS ALL IMMEDIATE');
  await run(
    transaction,
    `ALTER TABLE "serviceAttachments"
       DROP CONSTRAINT "serviceAttachments_instanceProject_check",
       ADD CONSTRAINT "serviceAttachments_instanceProject_check"
         CHECK ("instanceProjectId" = "projectId")`,
  );
  await run(
    transaction,
    `ALTER TABLE "serviceEnvEntries"
       DROP CONSTRAINT "serviceEnvEntries_carries_check",
       ADD CONSTRAINT "serviceEnvEntries_carries_check" CHECK ("carries" IN (${KINDS_AFTER}))`,
  );
  await addAdminVariables(transaction);
};

const countOf = async (transaction: Transaction, sql: string): Promise<number> =>
  (await rows<{ n: number }>(transaction, sql))[0]?.n ?? 0;

export const down = async (transaction: Transaction): Promise<void> => {
  await lock(transaction);
  const live = await countOf(
    transaction,
    `SELECT count(*)::int AS "n" FROM "serviceInstances"
      WHERE "service" = 'mysql' AND "projectId" IS NOT NULL AND "state" <> 'stopped'`,
  );
  if (live > 0) {
    throw new Error(
      `Cannot roll back migration 96: ${live} MySQL ${live === 1 ? 'instance of a project is' : 'instances of projects are'} not stopped, and the older code would neither see nor stop ${live === 1 ? 'its container' : 'their containers'}. ` +
        'Stop them with POST /api/v1/service-instances/:id/stop first, then roll back again.',
    );
  }
  const clashes = await rows<{ version: string; name: string }>(
    transaction,
    `SELECT a."version", d."name" FROM "serviceDatabases" d
       JOIN "serviceAttachments" a ON a."id" = d."attachmentId"
      WHERE a."service" = 'mysql'
      GROUP BY a."version", d."name" HAVING count(*) > 1 ORDER BY 1, 2`,
  );
  if (clashes.length > 0) {
    throw new Error(
      `Cannot roll back migration 96: one shared MySQL server per version holds a database name once, and two projects name ${clashes.map(({ version, name }) => `"${name}" on MySQL ${version}`).join(', ')}. ` +
        'Remove one of each pair (DELETE /api/v1/service-attachments/:id), then roll back again.',
    );
  }
  const own = await rows<{ id: number; line: string }>(
    transaction,
    `SELECT "id"::int AS "id", 'mysql ' || "version" || ', port ' || "port" || ': container hub-svc-mysql-'
            || "containerKey" || ', volume hub-svc-mysql-' || "containerKey" || '-data' AS "line"
       FROM "serviceInstances" WHERE "service" = 'mysql' AND "projectId" IS NOT NULL ORDER BY "id"`,
  );
  const attachments = await rows<{ id: number; version: string }>(
    transaction,
    `SELECT "id"::int AS "id", "version" FROM "serviceAttachments"
      WHERE "service" = 'mysql' ORDER BY "id"`,
  );
  await run(
    transaction,
    `ALTER TABLE "serviceAttachments"
       DROP CONSTRAINT "serviceAttachments_instanceProject_check",
       ADD CONSTRAINT "serviceAttachments_instanceProject_check"
         CHECK ("instanceProjectId" IN (0, "projectId"))`,
  );
  if (attachments.length > 0) {
    await run(
      transaction,
      `ALTER TABLE "serviceDatabases" DROP CONSTRAINT "serviceDatabases_attachment_fkey"`,
    );
    for (const { id, version } of attachments) {
      const [found] = await rows<{ id: number }>(
        transaction,
        `SELECT "id"::int AS "id" FROM "serviceInstances"
          WHERE "service" = 'mysql' AND "version" = :version AND "projectId" IS NULL`,
        { version },
      );
      const instanceId =
        found?.id ??
        (
          await rows<{ id: number }>(
            transaction,
            `INSERT INTO "serviceInstances" ("service", "version", "projectId", "port")
             VALUES ('mysql', :version, NULL, :port) RETURNING "id"::int AS "id"`,
            { version, port: await freePort(transaction) },
          )
        )[0]?.id;
      if (instanceId === undefined) throw new Error('Migration 96 down made no shared instance');
      await moveAttachment(transaction, { id, instanceId, instanceProjectId: 0 });
    }
    await run(transaction, `ALTER TABLE "serviceDatabases" ADD ${DATABASES_FKEY}`);
  }
  await run(
    transaction,
    `DELETE FROM "serviceInstances" WHERE "service" = 'mysql' AND "projectId" IS NOT NULL`,
  );
  await run(
    transaction,
    `DELETE FROM "serviceEnvEntries" WHERE "carries" IN ('adminUser', 'adminPassword')`,
  );
  await run(
    transaction,
    `ALTER TABLE "serviceEnvEntries"
       DROP CONSTRAINT "serviceEnvEntries_carries_check",
       ADD CONSTRAINT "serviceEnvEntries_carries_check" CHECK ("carries" IN (${KINDS_BEFORE}))`,
  );
  // after the changes, so a failure prints nothing; the commit comes after this function
  if (own.length > 0) {
    console.warn(
      `Migration 96 down: if this rollback commits, the services daemon keeps any of these that exist, which no instance row names any more (migration 75's header says how to remove them):\n${own.map(({ line }) => `  ${line}`).join('\n')}`,
    );
  }
};
