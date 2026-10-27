import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.createTable(
    'agents',
    {
      id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
      userId: {
        type: DataTypes.BIGINT,
        allowNull: false,
        references: { model: 'users', key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
      },
      name: { type: DataTypes.STRING, allowNull: false },
      definition: { type: DataTypes.TEXT, allowNull: false },
      defaultModel: { type: DataTypes.STRING, allowNull: false },
      defaultEffort: { type: DataTypes.STRING, allowNull: false },
      tools: { type: DataTypes.ARRAY(DataTypes.TEXT), allowNull: false, defaultValue: [] },
      createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
      updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    },
    { transaction },
  );
  // Serves "a user's agents" and the cascade delete.
  await queryInterface.addIndex('agents', ['userId'], { transaction });
  // Target of the join tables' composite foreign keys; see 3-rules.
  await queryInterface.addConstraint('agents', {
    type: 'unique',
    name: 'agents_id_userId_key',
    fields: ['id', 'userId'],
    transaction,
  });
  // Values as of this migration. Adding a model or effort later is a new migration that replaces
  // the constraint, so this file never changes after it has run.
  await queryInterface.addConstraint('agents', {
    type: 'check',
    name: 'agents_defaultModel_check',
    fields: ['defaultModel'],
    where: { defaultModel: ['haiku', 'sonnet', 'opus', 'fable'] },
    transaction,
  });
  await queryInterface.addConstraint('agents', {
    type: 'check',
    name: 'agents_defaultEffort_check',
    fields: ['defaultEffort'],
    where: { defaultEffort: ['low', 'medium', 'high', 'xhigh', 'max'] },
    transaction,
  });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.dropTable('agents', { transaction });
};
