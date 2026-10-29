import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

/*
 * An agent gets a description: one line, up to 255 characters like a rule's or runbook's (the
 * column is the same varchar(255)), saying what the agent is for. It is nullable because every agent
 * that exists today has none, and an agent without one is shown without one. It is read by the
 * people picking the agent and never sent to a model, so it is no part of the text the token
 * counts are measured on and the trigger of migration 16 leaves it alone. The down migration drops
 * the column and the descriptions in it; everything else about the agents is untouched.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.addColumn(
    'agents',
    'description',
    { type: DataTypes.STRING, allowNull: true },
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.removeColumn('agents', 'description', { transaction });
};
