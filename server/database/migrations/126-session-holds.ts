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
 * Existing rows: every session paused before this migration reads as an agent hold with no recorded
 * agent, whatever paused it, since the hub never wrote who did: the owner can release it, and so
 * can a lead, which is what every earlier pause allowed. None starts as an owner hold.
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
    `UPDATE "sessions" SET "agentHold" = true WHERE "paused" AND NOT "retired"`,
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
