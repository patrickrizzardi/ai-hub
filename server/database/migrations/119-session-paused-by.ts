import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Which pause holds a session (sessions.pausedBy, server/modules/sessions/pause.ts): the id of the
 * session whose pause_agent cascade paused this one. Null on a paused session means it is paused on
 * its own, by its owner or as the direct target of a pause; a session that is not paused has none.
 * Resuming the cascade's root resumes exactly the sessions that carry its id, so a session paused on
 * its own before stays paused.
 *
 * Stored, not kept in memory, because a hub restart (the redeploy this exists for) would otherwise
 * lose which pauses a cascade owns, and resume could not tell them from the owner's own.
 *
 * Nullable with no default: every session from before this migration, paused or not, has none,
 * which reads as paused on its own, as every earlier pause was. A plain column with no foreign key:
 * the root may be deleted or handed off, and a hand-off moves the marker to the successor in the
 * same transaction (handOff.ts); a marker naming a session that is gone only leaves its sessions
 * paused until the owner resumes them.
 *
 * The down drops the column; no other data changes.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "sessions" ADD COLUMN "pausedBy" UUID`, { transaction });
  // Serves the resume's lookup of the sessions a root holds.
  await sequelize.query(
    `CREATE INDEX "sessions_pausedBy" ON "sessions" ("pausedBy") WHERE "pausedBy" IS NOT NULL`,
    { transaction },
  );
};

// Dropping the column drops its index with it.
export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "sessions" DROP COLUMN "pausedBy"`, { transaction });
};
