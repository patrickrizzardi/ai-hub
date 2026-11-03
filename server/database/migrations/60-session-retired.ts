import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

/*
 * A session gets `retired`: true while its owner has set it aside (modules/sessions/sessionEdit.ts).
 * A retired session keeps everything, its conversation and its place in the org's trees, and only
 * leaves the Sessions list's default filters; the next message sent to it clears the flag
 * (modules/sessions/dispatch.ts).
 *
 * NOT NULL with false as the default: every session from before this migration is live, and
 * Postgres fills a constant default without rewriting the table. The down migration drops the
 * column, after which every session reads as live again.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.addColumn(
    'sessions',
    'retired',
    { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.removeColumn('sessions', 'retired', { transaction });
};
