import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The secrets store (modules/secrets): `secrets`, the sealed keys and tokens; `secretEvents`, the
 * change log beside them; and the accounts columns that point an account at its token.
 *
 * secrets: one row per value, sealed with AES-256-GCM (modules/secrets/crypto.ts). `ciphertext`
 * holds the encrypted value with its 16-byte tag at the end, `nonce` the 12 bytes it was sealed
 * with, `keyVersion` which key sealed it (1 is SECRETS_ENCRYPTION_KEY; a rotation adds 2). The
 * ciphertext is bound to (userId, kind, id), so a value copied onto another row does not open.
 * What the database refuses on its own:
 *  - a kind other than model, git and project;
 *  - a project secret without its project or variable name, and any other secret with either;
 *  - a variable name that is not capital letters, digits and underscores, or a project of another
 *    user (the key carries userId, as every key between owned rows does);
 *  - two secrets of one user and kind with one name (model and git), two of one project with one
 *    name or one variable name, and a git secret not named 'GitHub token' (so a user has one);
 *  - a nonce that is not 12 bytes, a key version under 1, and a Test result without its time.
 * Deleting the project deletes its secrets; deleting the user deletes them all.
 *
 * secretEvents: who did what to which secret, and when. secretId and projectId have no foreign
 * key, so the history stays after the secret or the project is deleted; name, previousName and
 * envName are snapshots for the same reason. No column can hold a value.
 *
 * accounts: `name`, what the owner calls it (the existing rows become 'Claude', and 'Claude 2' and
 * on for a user with several, oldest first); `isDefault`, true for each user's oldest account and
 * held to at most one per user by a partial unique index; `secretId`, its token, null for every
 * existing row (no account has a stored token). `token` goes: nothing read it, and every row held
 * '' (the seed script of the time wrote it), since agents then ran on the hub environment's CLAUDE_CODE_OAUTH_TOKEN (they now run
 * on the account's token stored here, read for each turn). The up refuses, with the count and
 * changing nothing, while any account holds a non-empty token, since dropping the column would
 * lose it unseen. The token's key carries userId, so an account can only point at its own user's
 * secret, and the database refuses deleting a secret an account points at.
 *
 * Deploy order: stop the hub, migrate, start the new hub. The code before this migration cannot
 * read accounts after it (no token column), and the code after it cannot read them before (no
 * name, isDefault or secretId), so no hub runs across the migration. Every existing account comes
 * out with no token ('needsToken'), and its owner enters one on the Secrets page before any session
 * runs on it.
 *
 * The down refuses, with the count and changing nothing, while `secrets` holds any row: it would
 * drop every stored value, which nothing could bring back. Keep each value somewhere of your own
 * (the hub never shows one), set accounts.secretId to null and delete the rows of secrets, then
 * roll back. Run with none, it drops the two
 * tables and the accounts columns, and gives accounts its token column back, '' for every row as
 * before. Each direction locks the table it counts first, so a row written while it counts cannot
 * slip in between the count and the change.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

const countOf = async (transaction: Transaction, sql: string): Promise<number> => {
  const [row] = await sequelize.query<{ n: number }>(sql, {
    type: QueryTypes.SELECT,
    transaction,
  });
  return row?.n ?? 0;
};

// Before the token column goes: no account may hold a token in it.
const refuseStoredTokens = async (transaction: Transaction): Promise<void> => {
  await run(transaction, 'LOCK TABLE "accounts" IN ACCESS EXCLUSIVE MODE');
  const held = await countOf(
    transaction,
    `SELECT count(*)::int AS "n" FROM "accounts" WHERE "token" <> ''`,
  );
  if (held > 0) {
    throw new Error(
      `Cannot run migration 69: ${held} ${held === 1 ? 'account holds' : 'accounts hold'} a token ` +
        'in accounts.token, which this migration drops. Note each token so it can be entered again ' +
        "on its account's Secrets card once the new hub is up, set accounts.token to '' on those " +
        'rows, then migrate again.',
    );
  }
};

const createSecrets = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "secrets" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
       "kind" TEXT NOT NULL,
       "name" TEXT NOT NULL,
       "ciphertext" BYTEA NOT NULL,
       "nonce" BYTEA NOT NULL,
       "keyVersion" INTEGER NOT NULL,
       "multiline" BOOLEAN NOT NULL,
       "projectId" BIGINT,
       "envName" TEXT,
       "expiresAt" TIMESTAMP WITH TIME ZONE,
       "lastUsedAt" TIMESTAMP WITH TIME ZONE,
       "testedAt" TIMESTAMP WITH TIME ZONE,
       "testResult" TEXT,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL,
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL,
       CONSTRAINT "secrets_kind_check" CHECK ("kind" IN ('model', 'git', 'project')),
       CONSTRAINT "secrets_scope_check" CHECK (
         ("kind" = 'project') = ("projectId" IS NOT NULL)
         AND ("kind" = 'project') = ("envName" IS NOT NULL)),
       CONSTRAINT "secrets_env_name_check" CHECK ("envName" ~ '^[A-Z_][A-Z0-9_]*$'),
       CONSTRAINT "secrets_git_name_check" CHECK ("kind" <> 'git' OR "name" = 'GitHub token'),
       CONSTRAINT "secrets_name_check" CHECK (btrim("name") <> ''),
       CONSTRAINT "secrets_nonce_check" CHECK (octet_length("nonce") = 12),
       CONSTRAINT "secrets_key_version_check" CHECK ("keyVersion" >= 1),
       CONSTRAINT "secrets_test_check" CHECK (
         ("testedAt" IS NULL) = ("testResult" IS NULL)
         AND ("testResult" IS NULL OR "testResult" IN ('accepted', 'refused', 'unreachable'))),
       CONSTRAINT "secrets_id_userId_key" UNIQUE ("id", "userId"),
       CONSTRAINT "secrets_project_fkey" FOREIGN KEY ("projectId", "userId")
         REFERENCES "projects" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
  // serves "a user's secrets" and the cascade from users
  await run(transaction, `CREATE INDEX "secrets_userId_idx" ON "secrets" ("userId")`);
  await run(
    transaction,
    `CREATE UNIQUE INDEX "secrets_user_kind_name_key" ON "secrets" ("userId", "kind", "name")
     WHERE "kind" <> 'project'`,
  );
  // also serves "this project's secrets" and the cascade from projects
  await run(
    transaction,
    `CREATE UNIQUE INDEX "secrets_project_env_name_key" ON "secrets" ("projectId", "envName")
     WHERE "kind" = 'project'`,
  );
  await run(
    transaction,
    `CREATE UNIQUE INDEX "secrets_project_name_key" ON "secrets" ("projectId", "name")
     WHERE "kind" = 'project'`,
  );
};

const createEvents = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "secretEvents" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
       "secretId" BIGINT,
       "kind" TEXT NOT NULL,
       "action" TEXT NOT NULL,
       "name" TEXT NOT NULL,
       "previousName" TEXT,
       "envName" TEXT,
       "projectId" BIGINT,
       "at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "secretEvents_kind_check" CHECK ("kind" IN ('model', 'git', 'project')),
       CONSTRAINT "secretEvents_action_check" CHECK ("action" IN ('created', 'replaced',
         'renamed', 'expiry-changed', 'deleted', 'imported', 'tested', 'assigned', 'unassigned'))
     )`,
  );
  // serves the log newest first, a user's whole log or one project's
  await run(
    transaction,
    `CREATE INDEX "secretEvents_user_id_idx" ON "secretEvents" ("userId", "id" DESC)`,
  );
  await run(
    transaction,
    `CREATE INDEX "secretEvents_project_id_idx" ON "secretEvents" ("projectId", "id" DESC)
     WHERE "projectId" IS NOT NULL`,
  );
};

const changeAccounts = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "accounts"
       ADD COLUMN "name" TEXT,
       ADD COLUMN "isDefault" BOOLEAN NOT NULL DEFAULT false,
       ADD COLUMN "secretId" BIGINT`,
  );
  await run(
    transaction,
    `UPDATE "accounts" AS "a"
        SET "name" = CASE WHEN "o"."n" = 1 THEN 'Claude' ELSE 'Claude ' || "o"."n" END,
            "isDefault" = ("o"."n" = 1)
       FROM (SELECT "id", row_number() OVER (PARTITION BY "userId" ORDER BY "id") AS "n"
               FROM "accounts") AS "o"
      WHERE "a"."id" = "o"."id"`,
  );
  await run(
    transaction,
    `ALTER TABLE "accounts"
       ALTER COLUMN "name" SET NOT NULL,
       ADD CONSTRAINT "accounts_name_check" CHECK (btrim("name") <> ''),
       ADD CONSTRAINT "accounts_userId_name_key" UNIQUE ("userId", "name"),
       ADD CONSTRAINT "accounts_secretId_key" UNIQUE ("secretId"),
       ADD CONSTRAINT "accounts_secret_fkey" FOREIGN KEY ("secretId", "userId")
         REFERENCES "secrets" ("id", "userId") ON UPDATE CASCADE,
       DROP COLUMN "token"`,
  );
  await run(
    transaction,
    `CREATE UNIQUE INDEX "accounts_one_default_key" ON "accounts" ("userId") WHERE "isDefault"`,
  );
};

export const up = async (transaction: Transaction): Promise<void> => {
  await refuseStoredTokens(transaction);
  await createSecrets(transaction);
  await createEvents(transaction);
  await changeAccounts(transaction);
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, 'LOCK TABLE "secrets" IN ACCESS EXCLUSIVE MODE');
  const stored = await countOf(transaction, `SELECT count(*)::int AS "n" FROM "secrets"`);
  if (stored > 0) {
    throw new Error(
      `Cannot roll back migration 69: ${stored} ${stored === 1 ? 'secret is' : 'secrets are'} ` +
        'stored, and the rollback would drop every value with no way back. Keep each value ' +
        'somewhere of your own first (the hub never shows one), then set accounts."secretId" to ' +
        'null, delete every row of secrets, and roll back again.',
    );
  }
  // dropping a column drops its constraints and the indexes on it
  await run(
    transaction,
    `ALTER TABLE "accounts"
       DROP COLUMN "secretId",
       DROP COLUMN "isDefault",
       DROP COLUMN "name",
       ADD COLUMN "token" TEXT NOT NULL DEFAULT ''`,
  );
  await run(transaction, `ALTER TABLE "accounts" ALTER COLUMN "token" DROP DEFAULT`);
  await run(transaction, `DROP TABLE "secretEvents"`);
  await run(transaction, `DROP TABLE "secrets"`);
};
