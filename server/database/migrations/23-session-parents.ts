import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Which session dispatched which: a session started by an agent through the hub's dispatch tool
 * (modules/claude/tools/) records the session of the agent that dispatched it. The hub reads the
 * links to decide whom a dispatcher may address (its own subtree, modules/sessions/hubOps.ts) and
 * to refuse a dispatch into the caller's own session or any session above it, which would leave two
 * agents waiting on each other.
 *
 * Nullable: a session the user started has no parent, and so does every row from before this
 * migration. The key carries userId, targeting sessions_id_userId_key (migration 19), so the
 * database refuses a parent that belongs to another user, and a session with no owner (from before
 * migration 17) can be no one's parent.
 *
 * ON DELETE SET NULL on the parent column only: deleting a session keeps the sessions it dispatched,
 * their transcripts and usage, as roots of their own. They then sit outside every other session's
 * subtree, so no agent can address them any more; the user still can. A cascade would delete work
 * the user may still want to read, for a link that only says who asked for it.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "sessions" ADD COLUMN "parentSessionId" UUID`, {
    transaction,
  });
  await sequelize.query(
    `ALTER TABLE "sessions" ADD CONSTRAINT "sessions_parent_fkey"
     FOREIGN KEY ("parentSessionId", "userId") REFERENCES "sessions" ("id", "userId")
     ON DELETE SET NULL ("parentSessionId") ON UPDATE CASCADE`,
    { transaction },
  );
  // Serves "the sessions this one dispatched" (agent_status) and the SET NULL on delete.
  await sequelize.query(
    `CREATE INDEX "sessions_parentSessionId" ON "sessions" ("parentSessionId")`,
    { transaction },
  );
};

// Dropping the column drops its constraint and index with it.
export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "sessions" DROP COLUMN "parentSessionId"`, { transaction });
};
