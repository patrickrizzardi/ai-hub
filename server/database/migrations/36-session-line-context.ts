import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * What the hub injected about the session's agent's place in the org chart when the session
 * started (sessions.lineContext, shared/validation/ContextBreakdown.ts LineContextBlock): a list of
 * blocks, each with its kind, title, the text the model was sent and that text's token count. The
 * CLI replays the system prompt it stored at session start, so a chart edit reaches only the
 * sessions started after it; this column is the record of what a session was sent, which the
 * session's context breakdown reads (modules/sessions/sessionContext.ts) and every later turn is
 * sent again (modules/sessions/dispatch.ts).
 *
 * NOT NULL with an empty list as the default: every session from before this migration started
 * with no line context, because none existed, so the empty list is true of them, not a guess.
 * Adding a column with a constant default does not rewrite the table.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "sessions" ADD COLUMN "lineContext" JSONB NOT NULL DEFAULT '[]'::jsonb`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "sessions" DROP COLUMN "lineContext"`, { transaction });
};
