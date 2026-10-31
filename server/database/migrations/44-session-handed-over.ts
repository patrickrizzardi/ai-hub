import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

/*
 * A session gets `handedOver`: true while its owner has handed it to one of their agents' sessions
 * (modules/sessions/handover.ts). A hand-over sets the session's parentSessionId to the receiving
 * session, so the receiver addresses it exactly as a session it dispatched; the flag is what tells
 * that parent apart from a dispatcher, and the owner's take-back clears both. A session view never
 * shows the flag itself: its `handedTo` is read from the flag and the parent
 * (shared/validation/Session.ts).
 *
 * NOT NULL with false as the default: no session from before this migration is handed over, and
 * Postgres fills a constant default without rewriting the table. The down migration drops the
 * column, which leaves a handed session's parent in place, so it reads as dispatched by its
 * receiver from then on.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.addColumn(
    'sessions',
    'handedOver',
    { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.removeColumn('sessions', 'handedOver', { transaction });
};
