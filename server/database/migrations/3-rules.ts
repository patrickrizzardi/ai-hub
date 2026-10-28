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
      // name and description are the rule's header: what an agent sees up front when the rule's
      // full content is only loaded on demand
      name: { type: DataTypes.STRING, allowNull: false },
      description: { type: DataTypes.STRING, allowNull: false },
      // stored exactly as it is injected: markdown, normalized before it is saved
      content: { type: DataTypes.TEXT, allowNull: false },
      // { by: 'ALWAYS' } | { by: 'GLOB', globs: [...] } | { by: 'RELEVANCE' }
      trigger: { type: DataTypes.JSONB, allowNull: false },
      createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
      updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    },
    { transaction },
  );
  // Names are unique per user. Leading with userId, it also serves "a user's rules" and the
  // cascade delete.
  await queryInterface.addIndex('rules', ['userId', 'name'], { unique: true, transaction });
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
