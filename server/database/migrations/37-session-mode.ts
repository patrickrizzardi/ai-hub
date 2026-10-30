import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * What a session may do (sessions.mode, shared/validation/Session.ts SessionMode): 'work', the
 * ordinary session, or 'consult', a read-only consultant another agent asked through consult_agent.
 * Written when the session starts and read on every run of it, so continuing a consultant keeps it
 * read-only.
 *
 * NOT NULL with 'work' as the default: every session from before this migration ran with its
 * agent's full tools, which is what 'work' means, so the default is true of them, not a guess.
 * Adding a column with a constant default does not rewrite the table.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "sessions" ADD COLUMN "mode" TEXT NOT NULL DEFAULT 'work'
       CONSTRAINT "sessions_mode_check" CHECK ("mode" IN ('work', 'consult'))`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "sessions" DROP COLUMN "mode"`, { transaction });
};
