import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

/*
 * A session gets `paused`: true while its owner, or the agent that dispatched it, has paused it
 * (modules/sessions/pause.ts). A paused session finishes the run it is in and then takes no new
 * message until it is resumed; what it is sent meanwhile is held in the hub process. The flag is
 * stored so a hub restart keeps the session paused rather than letting it run again unasked; the
 * held messages themselves are not stored. A session view never shows the flag itself: its `pause`
 * field is read from the flag and whether a run is open (shared/validation/Session.ts).
 *
 * NOT NULL with false as the default: every session from before this migration is not paused, and
 * Postgres fills a constant default without rewriting the table. The down migration drops the
 * column, which resumes every paused session as far as the stored state goes.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.addColumn(
    'sessions',
    'paused',
    { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.removeColumn('sessions', 'paused', { transaction });
};
