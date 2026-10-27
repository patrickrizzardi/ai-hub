import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

// The session's context fill after its latest response. Nullable: existing rows, and a session
// whose first response has not finished, have no reading yet.
export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.addColumn(
    'sessions',
    'contextTokens',
    { type: DataTypes.INTEGER, allowNull: true },
    { transaction },
  );
  await queryInterface.addColumn(
    'sessions',
    'contextWindow',
    { type: DataTypes.INTEGER, allowNull: true },
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.removeColumn('sessions', 'contextWindow', { transaction });
  await queryInterface.removeColumn('sessions', 'contextTokens', { transaction });
};
