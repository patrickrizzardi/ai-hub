import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * A user and a password per service database (docs/services.md, "Attachments, databases and
 * credentials"; server/modules/services/attachmentProvision.ts). Every database an attachment names
 * gets its own user on the server, granted that database alone, and its own sealed password, so an
 * agent holding one database's credentials cannot reach a sibling database of the same attachment.
 *
 *  - serviceDatabases.dbUser: the database's user. The attachment's first database (lowest position)
 *    keeps the attachment's own user (`hub_p<projectId>`, serviceAttachments.dbUser), so the
 *    database that carries the default variables never changes hands; every other database is
 *    `hub_p<projectId>_d<its id>`. The database refuses any other shape, a user of the `_d` form
 *    whose id is not the row's own, a user twice on one instance (no two databases on one server
 *    share a user), and two databases of one attachment on the bare `hub_p<n>` form.
 *  - serviceDatabases.secretId: the database's sealed password, a secret of kind `service`; the
 *    first database's is the attachment's own. Null only on a row this migration filled whose
 *    password is not sealed yet. The database will not let the secret go while the row stands
 *    (checked at commit, like the attachment's, since a project's delete cascades to both as
 *    separate steps), and refuses one secret on two databases.
 *
 * Existing rows: the first database of each attachment gets the attachment's user and secret;
 * every other gets its `_d<id>` name and no secret. The migration cannot make a user on a database
 * server, so the next provisioning of the attachment does it: the start hook, run on every start,
 * or, for an instance that keeps running, the first launch or services_start of the project
 * (refuseBroken treats a database with no sealed password as one to provision). It seals a new
 * password for the database, creates its user with it, and moves the database (on Postgres, its
 * ownership and every object in it; on MySQL, the grants) from the attachment's user to the new
 * one. No data moves or is lost.
 *
 * Deploy order: stop the hub, migrate, start the new hub. The up takes an ACCESS EXCLUSIVE lock on
 * serviceDatabases and waits at most 10 s for it (lock_timeout).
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
    `ALTER TABLE "serviceDatabases" ADD COLUMN "dbUser" TEXT, ADD COLUMN "secretId" BIGINT`,
  );
  await run(
    transaction,
    `UPDATE "serviceDatabases" AS d
        SET "dbUser" = CASE WHEN ranked."first" THEN a."dbUser"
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
    `ALTER TABLE "serviceDatabases"
       ALTER COLUMN "dbUser" SET NOT NULL,
       ADD CONSTRAINT "serviceDatabases_dbUser_check"
         CHECK ("dbUser" ~ '^hub_p[0-9]+$' OR "dbUser" ~ ('^hub_p[0-9]+_d' || "id" || '$')),
       ADD CONSTRAINT "serviceDatabases_instance_dbUser_key" UNIQUE ("instanceId", "dbUser"),
       ADD CONSTRAINT "serviceDatabases_secretId_key" UNIQUE ("secretId"),
       ADD CONSTRAINT "serviceDatabases_secret_fkey" FOREIGN KEY ("secretId")
         REFERENCES "secrets" ("id") DEFERRABLE INITIALLY DEFERRED`,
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
       DROP CONSTRAINT "serviceDatabases_dbUser_check",
       DROP COLUMN "secretId",
       DROP COLUMN "dbUser"`,
  );
};
