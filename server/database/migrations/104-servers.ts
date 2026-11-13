import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Server access (server/modules/hostAccess): the SSH servers each user adds, the private key that
 * logs in to one, and each user's switch for SSH. Two new tables, and the secrets store takes a
 * fifth kind, `server`.
 *
 *  - servers: one per user-owned server. host is a hostname or an IP address (the database holds
 *    the character set, the code the full form: shared/validation/Server.ts hostProblem), port 1-65535,
 *    sshUser the form `^[a-z_][a-z0-9_.-]{0,31}$`, which cannot start with `-` and so cannot be read
 *    by ssh as an option. keySecretId is the sealed private key, a secret of kind `server` of the
 *    same user (a composite key over the secret's id, user and kind, the key's kind held to
 *    'server'), which the database will not let go while the server stands; keyFingerprint is its
 *    public SHA256 fingerprint, set and cleared with it (a check holds the two together), and the
 *    only thing about the key any answer shows. hostKey is null until the user confirms it, and
 *    hostKeyConfirmedAt is set with it; loginUid and loginUidCheckedAt are what a connection test
 *    found (the host-key confirm and the test connection are a later card). riskAcknowledgedAt is
 *    when the user ticked "at your own risk / least privilege"; a server is not usable without it.
 *    A user's server names are unique. Deleting the user deletes their servers.
 *  - serverSettings: one row per user who has touched the SSH switch, `sshEnabled` false by
 *    default. No row means off. Deleting the user deletes the row.
 *
 * secrets: the kind check takes 'server'. The scope check needs no change: a server secret carries
 * no project and no variable name, as a git or model secret. A unique key over (id, userId, kind)
 * is what the server's key points at. secretEvents' kind check takes 'server' too. The redefined
 * checks are declared in the migration's step.
 *
 * Deploy order: stop the hub, migrate, start the new hub. The redefined checks take an ACCESS
 * EXCLUSIVE lock and scan secrets and secretEvents, and the code before this migration does not
 * know the new kind; the up waits at most 10 s for a lock (lock_timeout) rather than queue behind a
 * running hub.
 *
 * The down refuses while any server exists, with how many, since dropping one would lose the only
 * copy of its private key (delete each one first: DELETE /api/v1/servers/:id), then while a secret
 * of kind 'server' remains with no server row to own it. Run with none of either, it deletes the change log's
 * lines of kind 'server' (the older code cannot read the kind), printing how many, drops the two
 * tables (the SSH switches go with serverSettings: off is the default, so every user starts again
 * with SSH off), drops secrets_id_userId_kind_key and narrows both checks again.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

const countOf = async (transaction: Transaction, sql: string): Promise<number> => {
  const [row] = await sequelize.query<{ total: number }>(sql, {
    type: QueryTypes.SELECT,
    transaction,
  });
  // A count query always returns one row. Reading a missing row as 0 would let down()
  // pass its "no servers exist" guard and drop the tables with their data.
  if (row === undefined || typeof row.total !== 'number') {
    throw new Error(
      `Migration 104: the count query returned no usable row, so nothing was changed: ${sql}`,
    );
  }
  return row.total;
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `SET LOCAL lock_timeout = '10s'`);
  await run(
    transaction,
    `ALTER TABLE "secrets"
       DROP CONSTRAINT "secrets_kind_check",
       ADD CONSTRAINT "secrets_kind_check"
         CHECK ("kind" IN ('model', 'git', 'project', 'service', 'server')),
       ADD CONSTRAINT "secrets_id_userId_kind_key" UNIQUE ("id", "userId", "kind")`,
  );
  await run(
    transaction,
    `ALTER TABLE "secretEvents"
       DROP CONSTRAINT "secretEvents_kind_check",
       ADD CONSTRAINT "secretEvents_kind_check"
         CHECK ("kind" IN ('model', 'git', 'project', 'service', 'server'))`,
  );
  await run(
    transaction,
    `CREATE TABLE "serverSettings" (
       "userId" BIGINT PRIMARY KEY,
       "sshEnabled" BOOLEAN NOT NULL DEFAULT false,
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "serverSettings_user_fkey" FOREIGN KEY ("userId")
         REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
  await run(
    transaction,
    `CREATE TABLE "servers" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "name" TEXT NOT NULL,
       "host" TEXT NOT NULL,
       "port" INTEGER NOT NULL DEFAULT 22,
       "sshUser" TEXT NOT NULL,
       "keySecretId" BIGINT,
       "keySecretKind" TEXT NOT NULL DEFAULT 'server',
       "keyFingerprint" TEXT,
       "hostKey" TEXT,
       "hostKeyConfirmedAt" TIMESTAMP WITH TIME ZONE,
       "riskAcknowledgedAt" TIMESTAMP WITH TIME ZONE,
       "loginUid" BIGINT,
       "loginUidCheckedAt" TIMESTAMP WITH TIME ZONE,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "servers_name_check" CHECK (btrim("name") <> '' AND length("name") <= 100),
       CONSTRAINT "servers_host_check" CHECK ("host" ~ '^[A-Za-z0-9:][A-Za-z0-9.:-]{0,252}$'),
       CONSTRAINT "servers_port_check" CHECK ("port" BETWEEN 1 AND 65535),
       CONSTRAINT "servers_sshUser_check" CHECK ("sshUser" ~ '^[a-z_][a-z0-9_.-]{0,31}$'),
       CONSTRAINT "servers_keySecretKind_check" CHECK ("keySecretKind" = 'server'),
       CONSTRAINT "servers_keyFingerprint_check" CHECK (
         ("keySecretId" IS NULL) = ("keyFingerprint" IS NULL)
         AND ("keyFingerprint" IS NULL OR "keyFingerprint" ~ '^SHA256:[A-Za-z0-9+/]{43}$')),
       CONSTRAINT "servers_hostKey_check" CHECK (
         ("hostKey" IS NULL) = ("hostKeyConfirmedAt" IS NULL)
         AND ("hostKey" IS NULL OR btrim("hostKey") <> '')),
       CONSTRAINT "servers_loginUid_check" CHECK (
         ("loginUid" IS NULL OR ("loginUid" >= 0 AND "loginUidCheckedAt" IS NOT NULL))),
       CONSTRAINT "servers_userId_name_key" UNIQUE ("userId", "name"),
       CONSTRAINT "servers_id_userId_key" UNIQUE ("id", "userId"),
       CONSTRAINT "servers_keySecretId_key" UNIQUE ("keySecretId"),
       CONSTRAINT "servers_user_fkey" FOREIGN KEY ("userId")
         REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "servers_key_fkey" FOREIGN KEY ("keySecretId", "userId", "keySecretKind")
         REFERENCES "secrets" ("id", "userId", "kind")
     )`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `SET LOCAL lock_timeout = '10s'`);
  await run(transaction, 'LOCK TABLE "servers" IN SHARE MODE');
  const servers = await countOf(transaction, `SELECT count(*)::int AS "total" FROM "servers"`);
  if (servers > 0) {
    throw new Error(
      `Cannot roll back migration 104: ${servers} ${servers === 1 ? 'server holds its' : 'servers hold their'} only stored private key. ` +
        'Delete each one with DELETE /api/v1/servers/:id first, then roll back again.',
    );
  }
  await run(transaction, 'LOCK TABLE "secrets" IN SHARE MODE');
  const stray = await countOf(
    transaction,
    `SELECT count(*)::int AS "total" FROM "secrets" WHERE "kind" = 'server'`,
  );
  if (stray > 0) {
    throw new Error(
      `Cannot roll back migration 104: ${stray} server ${stray === 1 ? 'secret remains' : 'secrets remain'} with no server row to own ${stray === 1 ? 'it' : 'them'}. ` +
        `Delete them (DELETE FROM "secrets" WHERE "kind" = 'server'), then roll back again.`,
    );
  }
  await run(transaction, `DROP TABLE "servers"`);
  await run(transaction, `DROP TABLE "serverSettings"`);
  const lines = await countOf(
    transaction,
    `WITH gone AS (DELETE FROM "secretEvents" WHERE "kind" = 'server' RETURNING 1)
     SELECT count(*)::int AS "total" FROM gone`,
  );
  await run(
    transaction,
    `ALTER TABLE "secretEvents"
       DROP CONSTRAINT "secretEvents_kind_check",
       ADD CONSTRAINT "secretEvents_kind_check"
         CHECK ("kind" IN ('model', 'git', 'project', 'service'))`,
  );
  await run(
    transaction,
    `ALTER TABLE "secrets"
       DROP CONSTRAINT "secrets_id_userId_kind_key",
       DROP CONSTRAINT "secrets_kind_check",
       ADD CONSTRAINT "secrets_kind_check" CHECK ("kind" IN ('model', 'git', 'project', 'service'))`,
  );
  if (lines > 0) {
    console.warn(
      `Migration 104 down: if this rollback commits, ${lines} change log ${lines === 1 ? 'line' : 'lines'} of kind 'server' ${lines === 1 ? 'is' : 'are'} gone.`,
    );
  }
};
