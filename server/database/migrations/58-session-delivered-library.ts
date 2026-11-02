import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

/*
 * A session gets `deliveredLibrary`: what the agent was last told of its library, as a list of
 * `{ key, kind, name, hash }` items (modules/claude/context/libraryNote.ts): its definition, its
 * ALWAYS rules, its runbooks' lines and its org chart text, each by a hash of the text sent. Every
 * message the hub hands the session is compared with the library as it stands then, and what
 * differs goes with the message as a note (modules/sessions/libraryDelivery.ts), after which this
 * column holds what the library was.
 *
 * Nullable, with no default: a session from before this migration has no record of what its frozen
 * prompt held, so it stays null until its next message, which stores the library as it stands then
 * and sends no note. The down migration drops the column; sessions then keep the text they started
 * with, as before.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.addColumn(
    'sessions',
    'deliveredLibrary',
    { type: DataTypes.JSONB, allowNull: true },
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.removeColumn('sessions', 'deliveredLibrary', { transaction });
};
