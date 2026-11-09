import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * A user and a password per service database (docs/services.md, "Attachments, databases and
 * credentials"; server/modules/services/attachmentProvision.ts). Every database an attachment names
 * gets its own user on the server, granted that database alone, and its own sealed password, so an
 * agent holding one database's credentials cannot reach a sibling database of the same attachment.
 *
 * serviceDatabases gains:
 *  - projectId and userId: the attachment's, held to it by a composite key to serviceAttachments
 *    (id, projectId, userId), which this migration makes unique there, cascading its delete like
 *    the key over (attachmentId, instanceId). So a database row can never name another project or
 *    user than its attachment's.
 *  - dbUser: the database's user. The database refuses any name but `hub_p<its projectId>` (the
 *    attachment's own user, which only the first database uses) or `hub_p<its projectId>_d<its own
 *    id>`, a user twice on one instance (no two databases on one server share a user), and two
 *    databases of one attachment on the bare `hub_p<n>` form. So a user is never another project's.
 *  - secretId and secretKind: the database's sealed password, held by a composite key to secrets
 *    (id, userId, projectId, kind) with secretKind fixed to 'service', the way migration 76 holds
 *    the attachment's, so the password is a service secret of the same user and project, checked at
 *    commit (a project's delete cascades to the secret and the rows as separate steps); one secret on
 *    two databases is refused. The first database's is the attachment's own. Null only on a row this
 *    migration filled whose password is not sealed yet.
 *
 * Existing rows: projectId and userId come from the attachment; the first database of each
 * attachment (lowest position) gets the attachment's user and secret, every other its `_d<id>` name
 * and no secret, all before any constraint is added. The migration cannot make a user on a database
 * server, so provisioning does it, the next time anything relies on the attachment (the start hook,
 * every launch and services_start, an edit, an attach): it seals a password for the database, makes
 * its user with it, and makes the database that user's alone (on Postgres its ownership and every
 * object in it; on MySQL the grants). No data moves or is lost.
 *
 * Deploy order: stop the hub, migrate, start the new hub. The up takes an ACCESS EXCLUSIVE lock on
 * serviceDatabases and on serviceAttachments (its new unique key is built while the lock is held),
 * and, while the secrets key is added, a SHARE ROW EXCLUSIVE lock on secrets that blocks writes to
 * secrets for the moment the existing rows are checked; it waits at most 10 s for any of them
 * (lock_timeout). The tables are small: one row per attachment, database and secret.
 *
 * The down refuses while any database other than an attachment's first has a sealed password: its
 * user may exist on the server, and the older code, which knows only the attachment's user, would
 * hand that database to a user it can no longer reach on Postgres. Remove those databases from
 * their attachments first (PATCH /api/v1/service-attachments/:id with removeDatabases, which drops
 * their data), then roll back. With none, it drops what the up added.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `SET LOCAL lock_timeout = '10s'`);
  await run(transaction, 'LOCK TABLE "serviceDatabases" IN ACCESS EXCLUSIVE MODE');
  await run(
    transaction,
    `ALTER TABLE "serviceDatabases"
       ADD COLUMN "projectId" BIGINT,
       ADD COLUMN "userId" BIGINT,
       ADD COLUMN "dbUser" TEXT,
       ADD COLUMN "secretId" BIGINT,
       ADD COLUMN "secretKind" TEXT NOT NULL DEFAULT 'service'`,
  );
  await run(
    transaction,
    `UPDATE "serviceDatabases" AS d
        SET "projectId" = a."projectId",
            "userId" = a."userId",
            "dbUser" = CASE WHEN ranked."first" THEN a."dbUser"
                            ELSE 'hub_p' || a."projectId" || '_d' || d."id" END,
            "secretId" = CASE WHEN ranked."first" THEN a."secretId" END
       FROM "serviceAttachments" AS a,
            (SELECT "id", row_number() OVER (PARTITION BY "attachmentId" ORDER BY "position") = 1
                      AS "first"
               FROM "serviceDatabases") AS ranked
      WHERE a."id" = d."attachmentId" AND ranked."id" = d."id"`,
  );
  await run(
    transaction,
    `ALTER TABLE "serviceAttachments"
       ADD CONSTRAINT "serviceAttachments_id_project_user_key" UNIQUE ("id", "projectId", "userId")`,
  );
  await run(
    transaction,
    `ALTER TABLE "serviceDatabases"
       ALTER COLUMN "projectId" SET NOT NULL,
       ALTER COLUMN "userId" SET NOT NULL,
       ALTER COLUMN "dbUser" SET NOT NULL,
       ADD CONSTRAINT "serviceDatabases_owner_fkey" FOREIGN KEY ("attachmentId", "projectId", "userId")
         REFERENCES "serviceAttachments" ("id", "projectId", "userId") ON DELETE CASCADE,
       ADD CONSTRAINT "serviceDatabases_dbUser_check"
         CHECK ("dbUser" ~ ('^hub_p' || "projectId" || '(_d' || "id" || ')?$')),
       ADD CONSTRAINT "serviceDatabases_secretKind_check" CHECK ("secretKind" = 'service'),
       ADD CONSTRAINT "serviceDatabases_instance_dbUser_key" UNIQUE ("instanceId", "dbUser"),
       ADD CONSTRAINT "serviceDatabases_secretId_key" UNIQUE ("secretId"),
       ADD CONSTRAINT "serviceDatabases_secret_fkey"
         FOREIGN KEY ("secretId", "userId", "projectId", "secretKind")
         REFERENCES "secrets" ("id", "userId", "projectId", "kind")
         DEFERRABLE INITIALLY DEFERRED`,
  );
  await run(
    transaction,
    `CREATE UNIQUE INDEX "serviceDatabases_attachment_user_key"
       ON "serviceDatabases" ("attachmentId") WHERE "dbUser" ~ '^hub_p[0-9]+$'`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `SET LOCAL lock_timeout = '10s'`);
  await run(transaction, 'LOCK TABLE "serviceDatabases" IN ACCESS EXCLUSIVE MODE');
  const [row] = await sequelize.query<{ n: number }>(
    `SELECT count(*)::int AS "n" FROM "serviceDatabases"
      WHERE "secretId" IS NOT NULL AND "dbUser" !~ '^hub_p[0-9]+$'`,
    { type: QueryTypes.SELECT, transaction },
  );
  const sealed = row?.n ?? 0;
  if (sealed > 0) {
    throw new Error(
      `Cannot roll back migration 89: ${sealed} service ${sealed === 1 ? 'database has its' : 'databases have their'} own user and password, which the older code cannot reach. ` +
        'Remove each from its attachment (PATCH /api/v1/service-attachments/:id with removeDatabases; that drops its data), then roll back again.',
    );
  }
  await run(transaction, `DROP INDEX "serviceDatabases_attachment_user_key"`);
  await run(
    transaction,
    `ALTER TABLE "serviceDatabases"
       DROP CONSTRAINT "serviceDatabases_secret_fkey",
       DROP CONSTRAINT "serviceDatabases_secretId_key",
       DROP CONSTRAINT "serviceDatabases_instance_dbUser_key",
       DROP CONSTRAINT "serviceDatabases_secretKind_check",
       DROP CONSTRAINT "serviceDatabases_dbUser_check",
       DROP CONSTRAINT "serviceDatabases_owner_fkey",
       DROP COLUMN "secretKind",
       DROP COLUMN "secretId",
       DROP COLUMN "dbUser",
       DROP COLUMN "userId",
       DROP COLUMN "projectId"`,
  );
  await run(
    transaction,
    `ALTER TABLE "serviceAttachments" DROP CONSTRAINT "serviceAttachments_id_project_user_key"`,
  );
};
