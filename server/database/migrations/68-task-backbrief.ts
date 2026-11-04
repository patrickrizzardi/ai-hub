import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * A card's latest backbrief (server/modules/board/backbrief.ts): tasks.backbrief, the JSON object
 * the hub writes when a worker accepts the card with accept_task, holding the worker's confirmation,
 * backbrief and ambiguity list, which agent and session wrote it and when, who the accept waited on
 * and why, and where it stands (shared/validation/Backbrief.ts TaskBackbriefSchema). Null until the
 * card is first accepted with one, so every card from before this migration stays null. A check keeps
 * the column an object, so a reader never meets a bare string or array.
 *
 * And a fourth session mode, 'accept' (sessions.mode, shared/validation/Session.ts SessionMode): a
 * worker whose card waits on its leader's answer to its backbrief, held to reading and accepting
 * until the leader approves. Only the mode's check widens; no row is in the new mode yet. Beside it,
 * sessions.awaitsAccept: true for a session dispatched for a card on a line whose back brief switch
 * is on until an accept of its is approved or goes through without waiting, which the session's mode is
 * worked out from with its waiting cards (server/modules/board/briefMode.ts). False for every
 * session from before this migration, none of which was dispatched so.
 *
 * Adds two columns and a check, and widens the mode check. The down turns any accept session to
 * 'work' before narrowing the check back, since an accept row would fail it (code from before 68
 * has no backbrief to wait on, so such a session runs as every work session there does), drops
 * sessions.awaitsAccept, then drops tasks.backbrief and with it every card's stored backbrief, and
 * the record of which cards wait on their leader's answer to one (such a card is left blocked with
 * the hub's reason, which code from before 68 reads as an ordinary blocked card).
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "tasks" ADD COLUMN "backbrief" JSONB,
       ADD CONSTRAINT "tasks_backbrief_object"
         CHECK ("backbrief" IS NULL OR jsonb_typeof("backbrief") = 'object')`,
  );
  await run(
    transaction,
    `ALTER TABLE "sessions" DROP CONSTRAINT "sessions_mode_check",
       ADD CONSTRAINT "sessions_mode_check" CHECK ("mode" IN ('work', 'consult', 'brief', 'accept')),
       ADD COLUMN "awaitsAccept" BOOLEAN NOT NULL DEFAULT false`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `UPDATE "sessions" SET "mode" = 'work' WHERE "mode" = 'accept'`);
  await run(
    transaction,
    `ALTER TABLE "sessions" DROP CONSTRAINT "sessions_mode_check",
       ADD CONSTRAINT "sessions_mode_check" CHECK ("mode" IN ('work', 'consult', 'brief')),
       DROP COLUMN "awaitsAccept"`,
  );
  await run(
    transaction,
    `ALTER TABLE "tasks" DROP CONSTRAINT "tasks_backbrief_object", DROP COLUMN "backbrief"`,
  );
};
