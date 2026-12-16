import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "sessionMessages"
       ADD COLUMN "entryCount" SMALLINT,
       ADD COLUMN "entryCountVersion" SMALLINT`,
    { transaction },
  );
  await sequelize.query(
    `CREATE INDEX "sessionMessages_transcriptNumbering" ON "sessionMessages" ("sessionId", "id")
       INCLUDE ("entryCount", "entryCountVersion")
       WHERE "subpath" = '' AND "type" IN ('user', 'assistant', 'attachment')`,
    { transaction },
  );
  await sequelize.query(
    `CREATE TABLE "sessionToolUses" (
       "sessionId" UUID NOT NULL REFERENCES "sessions" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
       "toolId" TEXT NOT NULL,
       "name" TEXT,
       "startedAt" TEXT NOT NULL,
       PRIMARY KEY ("sessionId", "toolId")
     )`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`DROP TABLE "sessionToolUses"`, { transaction });
  await sequelize.query(`DROP INDEX "sessionMessages_transcriptNumbering"`, { transaction });
  await sequelize.query(
    `ALTER TABLE "sessionMessages" DROP COLUMN "entryCount", DROP COLUMN "entryCountVersion"`,
    { transaction },
  );
};
