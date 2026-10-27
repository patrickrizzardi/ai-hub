import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.createTable(
    'sessions',
    {
      // The SDK's session id, supplied by the caller.
      id: { type: DataTypes.UUID, primaryKey: true },
      accountId: {
        type: DataTypes.BIGINT,
        allowNull: false,
        references: { model: 'accounts', key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
      },
      title: { type: DataTypes.TEXT, allowNull: true },
      createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
      updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    },
    { transaction },
  );
  // Serves "this account's recent sessions"; its leading column also covers the foreign key.
  await queryInterface.addIndex('sessions', {
    fields: ['accountId', { name: 'updatedAt', order: 'DESC' }],
    transaction,
  });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.dropTable('sessions', { transaction });
};
