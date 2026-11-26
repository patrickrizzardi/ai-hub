import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The per-agent board admin switch (agents.boardAdmin). On, the agent may assign any card to any
 * agent and edit any card's fields and dependencies, and it sees every card
 * (server/modules/board/permission.ts, visibility.ts). The owner sets it and no agent can: it is not
 * part of a library change request. Off for every existing agent, so nothing changes for any agent
 * until the owner turns it on. The down drops the column.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "agents" ADD COLUMN "boardAdmin" BOOLEAN NOT NULL DEFAULT false`,
    {
      transaction,
    },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "agents" DROP COLUMN "boardAdmin"`, { transaction });
};
