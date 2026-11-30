import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The messages held for a paused session (modules/sessions/heldStore.ts), so a hub restart keeps
 * them: the pause itself is stored (sessions.paused, migration 43), and until now what it held lived
 * in process memory only.
 *
 * heldMessages: one row per held message, written when it is held and deleted when it is handed
 * over or dropped. `id` is the id its sender was told (a leftover keeps the id it was sent with).
 * `position` orders a session's rows: a normal hold takes the next one up, a hold placed ahead of
 * the rest (an interrupt's follow-up) the next one below the lowest, so it can be negative and no
 * row is ever renumbered. `shape` is 'text' for a message taken while the session's turn ran, which
 * can still go into that turn, and 'prompt' for one that would have started a turn. `blocks` is the
 * message as a JSON array, each block a string or {text, images: [{imageId, links}]}: an image's
 * bytes stay in sessionImages, where its send claimed them. `carried` is the earlier message ids a
 * prompt carries. `fromSessionId` is the session that sent it, null for the owner's or the hub's
 * own. `startsFirstTurn` is true for a message that would have started the session's very first
 * turn.
 *
 * The key over (sessionId, userId) of sessions holds a row to its session's owner; deleting a
 * session deletes its rows.
 *
 * Only adds: one table. The down drops it, and every message held at that moment with it.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "heldMessages" (
       "sessionId" UUID NOT NULL,
       "id" UUID NOT NULL,
       "userId" BIGINT NOT NULL,
       "position" BIGINT NOT NULL,
       "shape" TEXT NOT NULL CHECK ("shape" IN ('text', 'prompt')),
       "blocks" JSONB NOT NULL CHECK (jsonb_typeof("blocks") = 'array'),
       "carried" JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof("carried") = 'array'),
       "fromSessionId" UUID,
       "startsFirstTurn" BOOLEAN NOT NULL DEFAULT false,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "heldMessages_pkey" PRIMARY KEY ("sessionId", "id"),
       CONSTRAINT "heldMessages_position_key" UNIQUE ("sessionId", "position"),
       CONSTRAINT "heldMessages_session_fkey" FOREIGN KEY ("sessionId", "userId")
         REFERENCES "sessions" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `DROP TABLE "heldMessages"`);
};
