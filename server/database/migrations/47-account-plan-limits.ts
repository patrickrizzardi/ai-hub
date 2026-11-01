import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

/*
 * An account gets `planLimits`, the Claude plan's usage windows as the CLI last reported them
 * (shared/validation/PlanLimits.ts, written by modules/claude/planLimits.ts): the figures the top
 * bar's 5-hour and weekly meters show, kept so they survive a hub restart until the next run
 * reports again. Nullable with no default: an existing account has no report yet, and Postgres adds
 * the column without rewriting the table. The down migration drops it, losing only the last report.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.addColumn(
    'accounts',
    'planLimits',
    { type: DataTypes.JSONB, allowNull: true },
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.removeColumn('accounts', 'planLimits', { transaction });
};
