import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

/*
 * An org line gets `closingChecklist`, the delegate line's closing checklist switch: when on, the
 * agent dispatched along it is told to end its closing reply with what it did and did not do
 * (modules/claude/context/lineContext.ts, the debrief block). A consult line carries the column but
 * nothing reads it there.
 *
 * NOT NULL with true as the default: before this migration every dispatched agent was told to end
 * with the checklist, so every existing line keeps that behaviour, and Postgres fills a constant
 * default without rewriting the table. The down migration drops the column, after which every
 * dispatched agent is told to end with the checklist again.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.addColumn(
    'orgLines',
    'closingChecklist',
    { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.removeColumn('orgLines', 'closingChecklist', { transaction });
};
