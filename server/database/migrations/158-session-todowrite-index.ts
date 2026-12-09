import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `CREATE INDEX "sessionMessages_todoWrite" ON "sessionMessages" ("sessionId", "id")
     WHERE "type" = 'assistant' AND "subpath" = ''
       AND "payload"::text LIKE '%"name":"TodoWrite"%'`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`DROP INDEX "sessionMessages_todoWrite"`, { transaction });
};
