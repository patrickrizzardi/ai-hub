import { DataTypes } from 'sequelize';
import type { ModelAttributeColumnOptions, Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

// A function, not a shared object: Sequelize mutates each attribute definition it is given.
const count = (): ModelAttributeColumnOptions => ({ type: DataTypes.INTEGER, allowNull: false });

export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.createTable(
    'usage',
    {
      id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
      accountId: {
        type: DataTypes.BIGINT,
        allowNull: false,
        references: { model: 'accounts', key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
      },
      sessionId: {
        type: DataTypes.UUID,
        allowNull: false,
        references: { model: 'sessions', key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
      },
      model: { type: DataTypes.STRING, allowNull: false },
      resultUuid: { type: DataTypes.UUID, allowNull: false },
      inputTokens: count(),
      outputTokens: count(),
      cacheReadTokens: count(),
      cacheCreationTokens: count(),
      costMicros: count(),
      thinkingTokens: count(),
      webSearchRequests: count(),
      durationMs: count(),
      durationApiMs: count(),
      ttftMs: { type: DataTypes.INTEGER, allowNull: true },
      numTurns: count(),
      terminalReason: { type: DataTypes.TEXT, allowNull: true },
      isError: { type: DataTypes.BOOLEAN, allowNull: false },
      createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    },
    { transaction },
  );
  // Values as of this migration; a new model family is a new migration replacing the constraint.
  await queryInterface.addConstraint('usage', {
    type: 'check',
    name: 'usage_model_check',
    fields: ['model'],
    where: { model: ['haiku', 'sonnet', 'opus', 'fable'] },
    transaction,
  });
  // A retried write of the same response fails instead of double-counting.
  await queryInterface.addIndex('usage', ['resultUuid', 'model'], { unique: true, transaction });
  // Postgres does not index foreign keys; this serves per-session totals and the cascade delete.
  await queryInterface.addIndex('usage', ['sessionId'], { transaction });
  // "This account since the weekly reset". INCLUDE lets those sums read the index alone.
  await sequelize.query(
    `CREATE INDEX "usage_account_id_created_at" ON "usage" ("accountId", "createdAt")
     INCLUDE ("model", "inputTokens", "outputTokens", "cacheReadTokens", "cacheCreationTokens", "costMicros")`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.dropTable('usage', { transaction });
};
