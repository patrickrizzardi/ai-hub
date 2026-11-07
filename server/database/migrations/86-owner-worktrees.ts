import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Worktrees of the owner's own (server/modules/worktrees/lifecycle.ts createOwnerWorktree), beside
 * the agents' sessions' worktrees, in the same table.
 *
 * worktrees.kind: 'agent' (every existing row, and every row a session's worktree_create or a
 * dispatch makes) or 'owner' (one the owner made from the Editor). An owner row has no session, ever:
 * no session judges it, so the reconcile pass never removes it as merged, deleted on GitHub or
 * abandoned, and no agent's tool reaches it. An agent row may still lose its session (deleted), as
 * migration 71 allows.
 *
 * Only adds: a column with a constant default (no row is rewritten) and two checks every existing
 * row passes. The down refuses while any owner worktree is live, with how many: the older code would
 * read one as an agent's whose session was deleted, and its idle rule would remove it. Once none is,
 * it drops the column and both checks; a removed owner row then reads as a removed agent row with no
 * session, which is all the older code can tell.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "worktrees"
       ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'agent',
       ADD CONSTRAINT "worktrees_kind_check" CHECK ("kind" IN ('agent', 'owner')),
       ADD CONSTRAINT "worktrees_owner_session_check"
         CHECK ("kind" <> 'owner' OR "sessionId" IS NULL)`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, 'LOCK TABLE "worktrees" IN SHARE MODE');
  const [{ live } = { live: 0 }] = await sequelize.query<{ live: number }>(
    `SELECT count(*)::int AS "live" FROM "worktrees"
      WHERE "kind" = 'owner' AND "status" IN ('active', 'needsAttention')`,
    { type: QueryTypes.SELECT, transaction },
  );
  if (live > 0) {
    throw new Error(
      `Cannot roll back migration 86: ${live} owner ${live === 1 ? 'worktree is' : 'worktrees are'} still live. ` +
        'Remove them with DELETE /api/v1/worktrees/:id first, then roll back again, and only then deploy the older code.',
    );
  }
  await run(
    transaction,
    `ALTER TABLE "worktrees"
       DROP CONSTRAINT "worktrees_owner_session_check",
       DROP CONSTRAINT "worktrees_kind_check",
       DROP COLUMN "kind"`,
  );
};
