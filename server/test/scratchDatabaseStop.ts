import type { Sequelize } from 'sequelize';
import { dropScratchOnThrowawayServer } from './template-database';
import { settleHubWork } from './settleHubWork';

export const stopScratchDatabase = async (sequelize: Sequelize): Promise<void> => {
  await settleHubWork();
  await sequelize.close();
  await dropScratchOnThrowawayServer();
};
