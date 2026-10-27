import { DataTypes } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

export const up = async (): Promise<void> => {
  await queryInterface.createTable('sequelizeMeta', {
    table: {
      type: DataTypes.STRING,
      unique: true,
    },
  });
};

export const down = async (): Promise<void> => {
  await queryInterface.dropTable('sequelizeMeta');
};
