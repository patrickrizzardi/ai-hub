import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The hub's database backup to an S3-compatible bucket (server/modules/backup/, docs/backup.md):
 * one settings row for the whole hub, which also holds the status of the last run. Only a table is
 * added; no existing row is read, rewritten or removed.
 *
 *  - id is always 1 (the CHECK): the hub has one backup. The row is made here, with nothing set, so
 *    a read never has to create it.
 *  - endpointUrl, region, bucket are null until set; keyPrefix is '' for the bucket's root;
 *    runTime is the UTC time of day the daily run starts, as HH:MM; retentionDays is how many days
 *    of backups are kept.
 *  - the access key id and the secret access key are sealed (secrets/crypto.ts sealBound), each as
 *    ciphertext, nonce and the keyring version that sealed it: all three set or all three null. Nothing
 *    reads them back out but the run itself.
 *  - the lastRun* columns are the status of the last run: when it started, whether it is running,
 *    succeeded or failed, when it ended, the size of the object it uploaded, the error it failed
 *    with (never holding a secret), and the object's key. Null before the first run.
 *
 * The down drops the table, with the settings and the status in it.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

const sealedColumns = (name: string): string => `
       "${name}Ciphertext" BYTEA,
       "${name}Nonce" BYTEA,
       "${name}KeyVersion" INTEGER,
       CONSTRAINT "backupSettings_${name}_sealed_check" CHECK (
         ("${name}Ciphertext" IS NULL AND "${name}Nonce" IS NULL AND "${name}KeyVersion" IS NULL)
         OR ("${name}Ciphertext" IS NOT NULL AND "${name}Nonce" IS NOT NULL AND "${name}KeyVersion" >= 1)
       )`;

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "backupSettings" (
       "id" SMALLINT PRIMARY KEY CHECK ("id" = 1),
       "endpointUrl" TEXT,
       "region" TEXT,
       "bucket" TEXT,
       "keyPrefix" TEXT NOT NULL DEFAULT '',
       "runTime" TEXT NOT NULL DEFAULT '03:00' CHECK ("runTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
       "retentionDays" INTEGER NOT NULL DEFAULT 14 CHECK ("retentionDays" >= 1),
       ${sealedColumns('accessKeyId')},
       ${sealedColumns('secretAccessKey')},
       "lastRunStartedAt" TIMESTAMP WITH TIME ZONE,
       "lastRunFinishedAt" TIMESTAMP WITH TIME ZONE,
       "lastRunResult" TEXT CHECK ("lastRunResult" IN ('running', 'succeeded', 'failed')),
       "lastRunSizeBytes" BIGINT CHECK ("lastRunSizeBytes" >= 0),
       "lastRunError" TEXT,
       "lastRunObjectKey" TEXT,
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "backupSettings_lastRun_check" CHECK (
         ("lastRunResult" IS NULL AND "lastRunStartedAt" IS NULL)
         OR ("lastRunResult" IS NOT NULL AND "lastRunStartedAt" IS NOT NULL)
       )
     )`,
  );
  await run(transaction, `INSERT INTO "backupSettings" ("id") VALUES (1)`);
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `DROP TABLE "backupSettings"`);
};
