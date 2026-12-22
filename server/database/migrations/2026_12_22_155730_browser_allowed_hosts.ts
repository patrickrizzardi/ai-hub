import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `CREATE TABLE "browserAllowedHosts" (
       "id" BIGSERIAL PRIMARY KEY,
       "projectId" BIGINT NOT NULL,
       "userId" BIGINT NOT NULL,
       "host" TEXT NOT NULL,
       "port" INTEGER NOT NULL DEFAULT 443,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "browserAllowedHosts_host_check" CHECK ("host" = lower("host") AND btrim("host") <> ''),
       CONSTRAINT "browserAllowedHosts_port_check" CHECK ("port" BETWEEN 1 AND 65535),
       CONSTRAINT "browserAllowedHosts_entry_key" UNIQUE ("projectId", "host", "port"),
       CONSTRAINT "browserAllowedHosts_project_fkey" FOREIGN KEY ("projectId", "userId")
         REFERENCES "projects" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`DROP TABLE "browserAllowedHosts"`, { transaction });
};
