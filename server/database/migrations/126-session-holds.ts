import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Who holds a session (sessions.ownerHold, agentHold, pausedByAgentId, holdStopped; server/modules/
 * sessions/pause.ts, shared/validation/AgentControls.ts). `paused` stays the flag every reader
 * checks: true while either hold stands. ownerHold is the owner's per-agent Pause or Stop, which
 * only the owner releases; agentHold is a hold an agent set with pause_agent or stop_agent (the
 * root of its cascade in `pausedBy`, migration 119), released by that agent, any lead above it or the
 * owner; pausedByAgentId is the agent that set it; holdStopped says the hold came from a Stop.
 *
 * Existing rows: every session paused before this migration becomes an owner hold, `agentHold` stays
 * false. The hub never wrote who paused: a null `pausedBy` is either the owner's pause or the direct
 * target of a pause_agent, and a cascade marker can name a root the owner paused (a session born
 * under an owner-paused parent carries the parent as its root). Reading old holds as agent holds
 * would let any lead's resume_agent release a pause the owner set, and the owner has many old
 * per-agent pauses; reading them as owner holds costs only that the owner releases an old
 * pause_agent hold himself. `pausedBy` is left as it is, so the down loses nothing.
 *
 * A retired session loses its pause (a retired session is set aside, and the owner's bar counted
 * them as paused): `paused`, `pausedBy` and the new flags are cleared for every retired session. That
 * is a deliberate rewrite of the values, which the migration's step declares; the down cannot bring
 * those pauses back, and does not need to: a retired session is not worked with.
 *
 * The down drops the four columns; `paused` and `pausedBy` keep their values, so a session held by
 * either hold stays paused.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "sessions"
       ADD COLUMN "ownerHold" BOOLEAN NOT NULL DEFAULT false,
       ADD COLUMN "agentHold" BOOLEAN NOT NULL DEFAULT false,
       ADD COLUMN "pausedByAgentId" INTEGER,
       ADD COLUMN "holdStopped" BOOLEAN NOT NULL DEFAULT false`,
    { transaction },
  );
  await sequelize.query(
    `UPDATE "sessions" SET "ownerHold" = true WHERE "paused" AND NOT "retired"`,
    { transaction },
  );
  await sequelize.query(
    `UPDATE "sessions" SET "paused" = false, "pausedBy" = NULL WHERE "paused" AND "retired"`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "sessions"
       DROP COLUMN "ownerHold",
       DROP COLUMN "agentHold",
       DROP COLUMN "pausedByAgentId",
       DROP COLUMN "holdStopped"`,
    { transaction },
  );
};
