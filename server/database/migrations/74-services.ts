import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Services (docs/services.md, server/modules/services/, shared/validation/Services.ts): the
 * databases and caches the hub runs for projects. Three new tables; nothing that exists changes.
 *
 *  - servicesSettings: one row for the whole hub, like hubSettings: the key is fixed at 1 by a
 *    CHECK, and idleMinutes is null until the owner stores one, so the environment
 *    (HUB_SERVICE_IDLE_MINUTES) or the default (30) applies. Its bounds are the reader's, so they
 *    live in one place.
 *  - serviceSettings: one row per catalog service the owner has changed, keyed by the definition's
 *    name. A service with no row, and a null in a row, take the definition's defaults (off, and its
 *    newest major version), so a service added to the catalog needs no migration. The database
 *    holds an allowed version to the tag alphabet (no `/`, `:` or `@`, which could name another
 *    repository) and a list to 1 to 20 entries.
 *  - serviceInstances: one row per container the hub runs, global (a service instance is not a
 *    user's). What the database refuses by itself: a second instance of one service and version
 *    for one project, or for none (a shared instance); two instances on one published port, or a
 *    port outside 1024-65535; a state outside the five; a failed instance with no failure lines, or
 *    lines on any other state; a version outside the tag alphabet. wipedAt is when the owner last
 *    wiped the instance's data, cleared by its next start, which makes a fresh volume; null when its
 *    data was never wiped or has been in use since. containerKey names the
 *    instance's container and volume in the daemon, so a container left from an earlier database
 *    is never taken for a new row's. Deleting the project deletes its instance rows, and only the
 *    rows (the daemon's container and volume are not the database's): the project's delete removes
 *    them first (modules/projects/projects.ts deleteProject, through attachments.ts).
 *
 * The down refuses while any instance is not stopped (a failed one included: a failed start's
 * container may still run, since the hub does not always manage to stop it, and a daemon that did
 * not answer at the hub's start leaves running rows failed), with how many: those containers run,
 * and the older code would neither see nor stop them. Stop them first (POST
 * /api/v1/service-instances/:id/stop), then roll back.
 *
 * When it runs, the down drops every table, and with them what the services daemon cannot rebuild:
 *  - each instance's row, and so its containerKey. Its container and its data volume, once the
 *    instance has started (an instance never started has neither), stay in the daemon, named
 *    `hub-svc-<service>-<containerKey>` and `hub-svc-<service>-<containerKey>-data`
 *    (server/modules/services/containers.ts), but a later up gives new rows new keys, so the hub
 *    never finds them again. Once the tables are dropped, the down prints each row's service,
 *    version, port, container and volume. It runs inside the rollback's transaction, so the list
 *    says what is left if the rollback commits; a rollback that fails leaves the rows in place.
 *
 *    To get an instance's data back after a later up, in services-host (the daemon's socket is
 *    /sock/docker.sock there): first remove the old container, `docker -H unix:///sock/docker.sock
 *    rm hub-svc-<service>-<old key>`. Its volume survives, and the container must go, since a start
 *    reuses a container that exists (with its old port and image) and only creates one when there is
 *    none. Then take a row of the same service and version that has never started (the port it was
 *    given is free) and give it the old key (UPDATE "serviceInstances" SET "containerKey" = '<the
 *    old key>' WHERE "id" = <that row>); its next start creates a fresh container over the existing
 *    volume. To free the disk instead, remove the container, then the volume (`docker -H
 *    unix:///sock/docker.sock volume rm <name>`), which the daemon refuses while a container uses it;
 *  - the owner's service settings (which services are on, their allowed versions) and the idle
 *    timeout, which a later up starts again from the defaults.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

const SERVICE = `'^[a-z][a-z0-9-]{0,31}$'`;
const VERSION = `'^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'`;

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "servicesSettings" (
       "id" SMALLINT PRIMARY KEY DEFAULT 1 CHECK ("id" = 1),
       "idleMinutes" INTEGER,
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
     )`,
  );
  await run(transaction, `INSERT INTO "servicesSettings" ("id") VALUES (1)`);
  await run(
    transaction,
    `CREATE TABLE "serviceSettings" (
       "service" TEXT PRIMARY KEY CHECK ("service" ~ ${SERVICE}),
       "enabled" BOOLEAN,
       "allowedVersions" TEXT[],
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "serviceSettings_allowedVersions_check" CHECK (
         "allowedVersions" IS NULL OR (
           cardinality("allowedVersions") BETWEEN 1 AND 20
           AND array_position("allowedVersions", NULL) IS NULL
           AND array_to_string("allowedVersions", ' ') ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}( [A-Za-z0-9][A-Za-z0-9._-]{0,63})*$'
           -- one space per join, so no element holds a space of its own and passes as two tokens
           AND length(array_to_string("allowedVersions", ' '))
               - length(replace(array_to_string("allowedVersions", ' '), ' ', ''))
               = cardinality("allowedVersions") - 1
         )
       )
     )`,
  );
  await run(
    transaction,
    `CREATE TABLE "serviceInstances" (
       "id" BIGSERIAL PRIMARY KEY,
       "service" TEXT NOT NULL CHECK ("service" ~ ${SERVICE}),
       "version" TEXT NOT NULL CHECK ("version" ~ ${VERSION}),
       "projectId" BIGINT REFERENCES "projects" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
       "containerKey" UUID NOT NULL DEFAULT gen_random_uuid(),
       "port" INTEGER NOT NULL CHECK ("port" BETWEEN 1024 AND 65535),
       "state" TEXT NOT NULL DEFAULT 'stopped',
       "failure" TEXT,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "startedAt" TIMESTAMP WITH TIME ZONE,
       "wipedAt" TIMESTAMP WITH TIME ZONE,
       CONSTRAINT "serviceInstances_state_check"
         CHECK ("state" IN ('stopped', 'starting', 'running', 'stopping', 'failed')),
       CONSTRAINT "serviceInstances_failure_check"
         CHECK (("state" = 'failed') = ("failure" IS NOT NULL)),
       CONSTRAINT "serviceInstances_port_key" UNIQUE ("port"),
       CONSTRAINT "serviceInstances_containerKey_key" UNIQUE ("containerKey"),
       CONSTRAINT "serviceInstances_service_version_project_key"
         UNIQUE NULLS NOT DISTINCT ("service", "version", "projectId")
     )`,
  );
  // the cascade from projects
  await run(
    transaction,
    `CREATE INDEX "serviceInstances_projectId" ON "serviceInstances" ("projectId")`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, 'LOCK TABLE "serviceInstances" IN SHARE MODE');
  const [{ live } = { live: 0 }] = await sequelize.query<{ live: number }>(
    `SELECT count(*)::int AS "live" FROM "serviceInstances" WHERE "state" <> 'stopped'`,
    { type: QueryTypes.SELECT, transaction },
  );
  if (live > 0) {
    throw new Error(
      `Cannot roll back migration 74: ${live} service ${live === 1 ? 'instance is' : 'instances are'} not stopped. ` +
        'Stop them with POST /api/v1/service-instances/:id/stop first, then roll back again, and only then deploy the older code.',
    );
  }
  const left = await sequelize.query<{ line: string }>(
    `SELECT "service" || ' ' || "version" || ', port ' || "port" || ': container hub-svc-'
            || "service" || '-' || "containerKey" || ', volume hub-svc-' || "service" || '-'
            || "containerKey" || '-data' AS "line"
       FROM "serviceInstances" ORDER BY "id"`,
    { type: QueryTypes.SELECT, transaction },
  );
  await run(transaction, `DROP TABLE "serviceInstances"`);
  await run(transaction, `DROP TABLE "serviceSettings"`);
  await run(transaction, `DROP TABLE "servicesSettings"`);
  // after the drops, so a drop that fails prints nothing; the commit comes after this function,
  // so the warning says what is left if it commits
  if (left.length > 0) {
    console.warn(
      `Migration 74 down: if this rollback commits, the services daemon keeps any of these that exist, which no instance row names any more (the migration's header says how to recover or remove them):\n${left.map(({ line }) => `  ${line}`).join('\n')}`,
    );
  }
};
