import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.createTable(
    'rules',
    {
      id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
      userId: {
        type: DataTypes.BIGINT,
        allowNull: false,
        references: { model: 'users', key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
      },
      content: { type: DataTypes.TEXT, allowNull: false },
      trigger: { type: DataTypes.JSONB, allowNull: false },
      createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
      updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    },
    { transaction },
  );
  // Serves "a user's rules" and the cascade delete.
  await queryInterface.addIndex('rules', ['userId'], { transaction });
  // id alone is already unique; this pair exists as the target agentRules' composite foreign key
  // points at, so a link can only join an agent and a rule with the same owner.
  await queryInterface.addConstraint('rules', {
    type: 'unique',
    name: 'rules_id_userId_key',
    fields: ['id', 'userId'],
    transaction,
  });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.dropTable('rules', { transaction });
};
