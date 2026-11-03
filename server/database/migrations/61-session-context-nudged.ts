import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

/*
 * A session gets `contextNudgedAt`: when the hub first asked its agent, because its context had
 * grown large, to stop and reply with a checklist (claude/execute.ts, claude/runWatch.ts). The
 * nudge is sent at most once per session, so a run that resumes an already large session is not
 * told to wrap up again at its first step.
 *
 * Nullable with no default, so null, the value every session from before this migration reads as,
 * means never nudged. Postgres adds a nullable column without rewriting the table. The down
 * migration drops the column, after which every session reads as never nudged and can be nudged
 * once more.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.addColumn(
    'sessions',
    'contextNudgedAt',
    { type: DataTypes.DATE, allowNull: true },
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.removeColumn('sessions', 'contextNudgedAt', { transaction });
};
