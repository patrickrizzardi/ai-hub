import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

/*
 * A stored transcript entry gets `fromSessionId`: for a user message another session sent (a
 * dispatch, an addendum or approval, a consult question, a question asked up the line, a report sent
 * up as a wake-up), the session that sent it. The session store writes it as the row is stored
 * (claude/sessionStore.ts). It is nullable and stays null for the owner's messages, the hub's own
 * (nudges, the interrupt note) and every entry that is not a user message, and for every row stored
 * before this migration: who sent those was never recorded, so a transcript reads them as before,
 * the owner's or, by their wrapping, the hub's (sessions/transcript.ts).
 *
 * Adding a nullable column with no default only changes the catalogue, so it does not rewrite the
 * table. No foreign key and no index: the column records who sent the message and nothing looks rows
 * up by it, and a key would have to be checked on every insert into the largest table. The down
 * migration drops the column and the senders in it.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.addColumn(
    'sessionMessages',
    'fromSessionId',
    { type: DataTypes.UUID, allowNull: true },
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.removeColumn('sessionMessages', 'fromSessionId', { transaction });
};
