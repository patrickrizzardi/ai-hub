import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.createTable(
    'sequelizeMeta',
    {
      table: {
        type: DataTypes.STRING,
        unique: true,
      },
    },
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.dropTable('sequelizeMeta', { transaction });
};
