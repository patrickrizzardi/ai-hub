import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Service attachments (docs/services.md, "Attachments, databases and credentials";
 * server/modules/services/attachments.ts): a project's use of one service version, the databases it
 * names there, and the environment variables its sessions get from it. Three new tables, and the
 * secrets store takes a fourth kind, `service`.
 *
 *  - serviceAttachments: one per project, service and version. It points at the instance it uses
 *    (the project's own for an instance-per-project service, the shared one for MySQL), and the
 *    database refuses one whose service and version are not that instance's (a composite key to
 *    serviceInstances), a second attachment of one service and version to one project, a scope
 *    other than `project` and `session`, and a database user not named `hub_p<projectId>`: the user
 *    comes from the project's id, never from a database name, since provisioning brings an existing
 *    user's password up to date and two projects must never reach one user. secretId is its
 *    generated password, a sealed secret of kind `service` the database will not let go while the
 *    attachment stands. failure is why its last provisioning failed (its password would not open,
 *    the service refused its user), scrubbed, or null. Deleting the project deletes its attachments (the hub deprovisions them
 *    first, modules/projects/projects.ts deleteProject); an instance cannot be deleted while an
 *    attachment uses it, nor its password. Those two keys are checked at commit, since a project's
 *    delete cascades to the instance, the secret and the attachment as separate steps, and a check
 *    made between two of them would refuse a delete that removes all three.
 *  - serviceDatabases: the databases an attachment names, the first (position 0) the default. The
 *    database refuses a name outside lowercase letters, digits and `_`, two names in one
 *    attachment, and one name twice on one instance (instanceId follows the attachment's).
 *    The wider rule for a shared server (no name that extends another with `_`) is the code's.
 *  - serviceEnvEntries: the variables an attachment owns. Each names which value it carries (host,
 *    port, user, password, database or url) and, for a database or a url, which of the attachment's
 *    databases. The database refuses a variable name that is not capital letters, digits and `_`,
 *    one name twice in one project across all its attachments, an unknown value kind, a database
 *    entry without its database, and a database from another attachment. The six defaults of an
 *    attachment (isDefault) keep their kind; a label is what the Secrets page calls an extra.
 *
 * secrets: the kind check takes 'service', and a service secret carries its project (so the
 * project's delete takes it) and no variable name. secretEvents' kind check takes 'service' too.
 * Both are redefinitions of an existing constraint, declared in the migration's step.
 *
 * The down refuses while any attachment exists, with how many, since dropping one would lose the
 * only copy of its password while its user and databases stay on the server: detach every
 * attachment first (DELETE /api/v1/service-attachments/:id), then roll back. Run with none, it
 * deletes the change log's lines of kind 'service' (their attachments are gone, and the older code
 * cannot read the kind), printing how many, drops the three tables and narrows both checks again.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

const VERSION = `'^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'`;

const secretsUp = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "secrets"
       DROP CONSTRAINT "secrets_kind_check",
       ADD CONSTRAINT "secrets_kind_check" CHECK ("kind" IN ('model', 'git', 'project', 'service')),
       DROP CONSTRAINT "secrets_scope_check",
       ADD CONSTRAINT "secrets_scope_check" CHECK (
         ("kind" IN ('project', 'service')) = ("projectId" IS NOT NULL)
         AND ("kind" = 'project') = ("envName" IS NOT NULL))`,
  );
  await run(
    transaction,
    `ALTER TABLE "secretEvents"
       DROP CONSTRAINT "secretEvents_kind_check",
       ADD CONSTRAINT "secretEvents_kind_check"
         CHECK ("kind" IN ('model', 'git', 'project', 'service'))`,
  );
};

export const up = async (transaction: Transaction): Promise<void> => {
  await secretsUp(transaction);
  await run(
    transaction,
    `ALTER TABLE "serviceInstances"
       ADD CONSTRAINT "serviceInstances_id_service_version_key" UNIQUE ("id", "service", "version")`,
  );
  await run(
    transaction,
    `CREATE TABLE "serviceAttachments" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "projectId" BIGINT NOT NULL,
       "instanceId" BIGINT NOT NULL,
       "service" TEXT NOT NULL,
       "version" TEXT NOT NULL CHECK ("version" ~ ${VERSION}),
       "scope" TEXT NOT NULL DEFAULT 'project',
       "dbUser" TEXT NOT NULL,
       "secretId" BIGINT NOT NULL,
       "lastUsedAt" TIMESTAMP WITH TIME ZONE,
       "failure" TEXT,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "serviceAttachments_scope_check" CHECK ("scope" IN ('project', 'session')),
       CONSTRAINT "serviceAttachments_dbUser_check" CHECK ("dbUser" = 'hub_p' || "projectId"),
       CONSTRAINT "serviceAttachments_project_service_version_key"
         UNIQUE ("projectId", "service", "version"),
       CONSTRAINT "serviceAttachments_secretId_key" UNIQUE ("secretId"),
       CONSTRAINT "serviceAttachments_id_projectId_key" UNIQUE ("id", "projectId"),
       CONSTRAINT "serviceAttachments_id_instanceId_key" UNIQUE ("id", "instanceId"),
       CONSTRAINT "serviceAttachments_project_fkey" FOREIGN KEY ("projectId", "userId")
         REFERENCES "projects" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "serviceAttachments_instance_fkey" FOREIGN KEY ("instanceId", "service", "version")
         REFERENCES "serviceInstances" ("id", "service", "version") ON UPDATE CASCADE
         DEFERRABLE INITIALLY DEFERRED,
       CONSTRAINT "serviceAttachments_secret_fkey" FOREIGN KEY ("secretId", "userId")
         REFERENCES "secrets" ("id", "userId") ON UPDATE CASCADE
         DEFERRABLE INITIALLY DEFERRED
     )`,
  );
  // the instance's attachments (the start hook, the settings guards, an instance's delete)
  await run(
    transaction,
    `CREATE INDEX "serviceAttachments_instanceId" ON "serviceAttachments" ("instanceId")`,
  );
  await run(
    transaction,
    `CREATE INDEX "serviceAttachments_service_version" ON "serviceAttachments" ("service", "version")`,
  );
  await run(
    transaction,
    `CREATE TABLE "serviceDatabases" (
       "id" BIGSERIAL PRIMARY KEY,
       "attachmentId" BIGINT NOT NULL,
       "instanceId" BIGINT NOT NULL,
       "name" TEXT NOT NULL CHECK ("name" ~ '^[a-z_][a-z0-9_]{0,62}$'),
       "position" INTEGER NOT NULL CHECK ("position" >= 0),
       CONSTRAINT "serviceDatabases_attachment_fkey" FOREIGN KEY ("attachmentId", "instanceId")
         REFERENCES "serviceAttachments" ("id", "instanceId") ON DELETE CASCADE,
       CONSTRAINT "serviceDatabases_attachment_name_key" UNIQUE ("attachmentId", "name"),
       CONSTRAINT "serviceDatabases_attachment_position_key" UNIQUE ("attachmentId", "position"),
       CONSTRAINT "serviceDatabases_instance_name_key" UNIQUE ("instanceId", "name"),
       CONSTRAINT "serviceDatabases_id_attachmentId_key" UNIQUE ("id", "attachmentId")
     )`,
  );
  await run(
    transaction,
    `CREATE TABLE "serviceEnvEntries" (
       "id" BIGSERIAL PRIMARY KEY,
       "attachmentId" BIGINT NOT NULL,
       "projectId" BIGINT NOT NULL,
       "envName" TEXT NOT NULL,
       "carries" TEXT NOT NULL,
       "databaseId" BIGINT,
       "isDefault" BOOLEAN NOT NULL,
       "label" TEXT,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "serviceEnvEntries_envName_check"
         CHECK ("envName" ~ '^[A-Z_][A-Z0-9_]*$' AND length("envName") <= 128),
       CONSTRAINT "serviceEnvEntries_carries_check"
         CHECK ("carries" IN ('host', 'port', 'user', 'password', 'database', 'url')),
       CONSTRAINT "serviceEnvEntries_database_check" CHECK (
         ("carries" <> 'database' OR "databaseId" IS NOT NULL)
         AND ("carries" IN ('database', 'url') OR "databaseId" IS NULL)),
       CONSTRAINT "serviceEnvEntries_label_check" CHECK ("label" IS NULL OR btrim("label") <> ''),
       CONSTRAINT "serviceEnvEntries_project_envName_key" UNIQUE ("projectId", "envName"),
       CONSTRAINT "serviceEnvEntries_attachment_fkey" FOREIGN KEY ("attachmentId", "projectId")
         REFERENCES "serviceAttachments" ("id", "projectId") ON DELETE CASCADE,
       CONSTRAINT "serviceEnvEntries_database_fkey" FOREIGN KEY ("databaseId", "attachmentId")
         REFERENCES "serviceDatabases" ("id", "attachmentId") ON DELETE CASCADE
     )`,
  );
  await run(
    transaction,
    `CREATE INDEX "serviceEnvEntries_attachmentId" ON "serviceEnvEntries" ("attachmentId")`,
  );
};

const countOf = async (transaction: Transaction, sql: string): Promise<number> => {
  const [row] = await sequelize.query<{ n: number }>(sql, {
    type: QueryTypes.SELECT,
    transaction,
  });
  return row?.n ?? 0;
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, 'LOCK TABLE "serviceAttachments" IN SHARE MODE');
  const attached = await countOf(
    transaction,
    `SELECT count(*)::int AS "n" FROM "serviceAttachments"`,
  );
  if (attached > 0) {
    throw new Error(
      `Cannot roll back migration 74: ${attached} service ${attached === 1 ? 'attachment holds its' : 'attachments hold their'} only stored password. ` +
        'Detach each one with DELETE /api/v1/service-attachments/:id first (that drops its databases and user), then roll back again.',
    );
  }
  await run(transaction, `DROP TABLE "serviceEnvEntries"`);
  await run(transaction, `DROP TABLE "serviceDatabases"`);
  await run(transaction, `DROP TABLE "serviceAttachments"`);
  await run(
    transaction,
    `ALTER TABLE "serviceInstances" DROP CONSTRAINT "serviceInstances_id_service_version_key"`,
  );
  await run(transaction, 'LOCK TABLE "secrets" IN SHARE MODE');
  const stray = await countOf(
    transaction,
    `SELECT count(*)::int AS "n" FROM "secrets" WHERE "kind" = 'service'`,
  );
  if (stray > 0) {
    throw new Error(
      `Cannot roll back migration 74: ${stray} service ${stray === 1 ? 'secret is' : 'secrets are'} left with no attachment. ` +
        `Delete them (DELETE FROM "secrets" WHERE "kind" = 'service'), then roll back again.`,
    );
  }
  const lines = await countOf(
    transaction,
    `WITH gone AS (DELETE FROM "secretEvents" WHERE "kind" = 'service' RETURNING 1)
     SELECT count(*)::int AS "n" FROM gone`,
  );
  await run(
    transaction,
    `ALTER TABLE "secretEvents"
       DROP CONSTRAINT "secretEvents_kind_check",
       ADD CONSTRAINT "secretEvents_kind_check" CHECK ("kind" IN ('model', 'git', 'project'))`,
  );
  await run(
    transaction,
    `ALTER TABLE "secrets"
       DROP CONSTRAINT "secrets_kind_check",
       ADD CONSTRAINT "secrets_kind_check" CHECK ("kind" IN ('model', 'git', 'project')),
       DROP CONSTRAINT "secrets_scope_check",
       ADD CONSTRAINT "secrets_scope_check" CHECK (
         ("kind" = 'project') = ("projectId" IS NOT NULL)
         AND ("kind" = 'project') = ("envName" IS NOT NULL))`,
  );
  if (lines > 0) {
    console.warn(
      `Migration 74 down: if this rollback commits, ${lines} change log ${lines === 1 ? 'line' : 'lines'} of kind 'service' ${lines === 1 ? 'is' : 'are'} gone.`,
    );
  }
};
