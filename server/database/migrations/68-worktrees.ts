import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Sessions' git worktrees and the hub-side git tools (server/modules/worktrees/,
 * shared/validation/Worktree.ts). Four changes, none of which touches an existing row's values:
 *
 *  - worktrees: one row per worktree the hub made for a session, kept after the folder is removed
 *    as the record of how it ended. The keys carry userId, so a row can only name its own user's
 *    project and session (projects_id_userId_key and sessions_id_userId_key). Deleting the project
 *    deletes its rows (its folders go with the hub's own sweep); deleting the session keeps the row
 *    with sessionId null, so a worktree with unpushed work is still listed for the owner. What the
 *    database refuses by itself: a second live worktree for one session, or for one branch of one
 *    project (two partial unique indexes over the live statuses); a status outside the five; a
 *    removedAt that disagrees with a final status; an attention note on anything but a
 *    needsAttention row, or one missing there; a removalReason that is not a final status; a
 *    pushedSha or startSha that is not 40 hex digits; a path used twice.
 *  - projects.gitApproval: 'ask' (the default, every existing project) or 'auto'.
 *  - hubSettings.worktreeIdleDays: null, so the environment or the default (7) applies.
 *  - libraryChanges: the kind check widens to take 'git' (an agent's gated git action, waiting for
 *    the owner) under the same name, and libraryChanges_git_create_only keeps a git request a
 *    create.
 *
 * The down refuses while any worktree is live (active or needsAttention), with how many: those
 * folders hold sessions' work, and the older code would never clean them up. Once none is, it drops
 * the table, the two columns and the new check, and narrows the kind check again, which no git
 * request may survive: under a lock on libraryChanges it first deletes every request of kind 'git'
 * and says how many in its log (a git request is only ever replaced by another git request, so the delete removes no
 * request of another kind). The worktree folders on disk are not the database's: roll the code
 * back first, then run the down, then remove WORKTREES_ROOT by hand if it is no longer wanted.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

const LIVE = `('active', 'needsAttention')`;
const FINAL = `('merged', 'abandoned', 'removed')`;

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "worktrees" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
       "projectId" BIGINT NOT NULL,
       "sessionId" UUID,
       "branch" TEXT NOT NULL CHECK (length("branch") BETWEEN 1 AND 200),
       "baseBranch" TEXT NOT NULL CHECK (length("baseBranch") BETWEEN 1 AND 200),
       "path" TEXT NOT NULL,
       "status" TEXT NOT NULL DEFAULT 'active',
       "attention" TEXT,
       "removalReason" TEXT,
       "prNumber" INTEGER CHECK ("prNumber" > 0),
       "pushedSha" TEXT CHECK ("pushedSha" ~ '^[0-9a-f]{40}$'),
       "startSha" TEXT CHECK ("startSha" ~ '^[0-9a-f]{40}$'),
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "mergedAt" TIMESTAMP WITH TIME ZONE,
       "removedAt" TIMESTAMP WITH TIME ZONE,
       CONSTRAINT "worktrees_status_check"
         CHECK ("status" IN ${LIVE} OR "status" IN ${FINAL}),
       CONSTRAINT "worktrees_removed_check"
         CHECK (("status" IN ${FINAL}) = ("removedAt" IS NOT NULL)),
       CONSTRAINT "worktrees_attention_check"
         CHECK (("status" = 'needsAttention') = ("attention" IS NOT NULL)),
       CONSTRAINT "worktrees_removalReason_check"
         CHECK ("removalReason" IS NULL OR "removalReason" IN ${FINAL}),
       CONSTRAINT "worktrees_path_key" UNIQUE ("path"),
       CONSTRAINT "worktrees_project_fkey" FOREIGN KEY ("projectId", "userId")
         REFERENCES "projects" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "worktrees_session_fkey" FOREIGN KEY ("sessionId", "userId")
         REFERENCES "sessions" ("id", "userId") ON DELETE SET NULL ("sessionId") ON UPDATE CASCADE
     )`,
  );
  await run(
    transaction,
    `CREATE UNIQUE INDEX "worktrees_session_live_key" ON "worktrees" ("sessionId")
       WHERE "status" IN ${LIVE}`,
  );
  await run(
    transaction,
    `CREATE UNIQUE INDEX "worktrees_branch_live_key" ON "worktrees" ("projectId", "branch")
       WHERE "status" IN ${LIVE}`,
  );
  // the owner's list (GET /api/v1/worktrees) and the reconcile pass read by user and status
  await run(
    transaction,
    `CREATE INDEX "worktrees_userId_status" ON "worktrees" ("userId", "status")`,
  );
  // a session's own worktree, and the cascades from sessions and projects
  await run(transaction, `CREATE INDEX "worktrees_sessionId" ON "worktrees" ("sessionId")`);
  await run(transaction, `CREATE INDEX "worktrees_projectId" ON "worktrees" ("projectId")`);
  await run(
    transaction,
    `ALTER TABLE "projects" ADD COLUMN "gitApproval" TEXT NOT NULL DEFAULT 'ask'
       CONSTRAINT "projects_gitApproval_check" CHECK ("gitApproval" IN ('ask', 'auto'))`,
  );
  await run(transaction, `ALTER TABLE "hubSettings" ADD COLUMN "worktreeIdleDays" INTEGER`);
  await run(
    transaction,
    `ALTER TABLE "libraryChanges"
       DROP CONSTRAINT "libraryChanges_kind_check",
       ADD CONSTRAINT "libraryChanges_kind_check"
         CHECK ("kind" IN ('agent', 'rule', 'runbook', 'role', 'project', 'org', 'git')),
       ADD CONSTRAINT "libraryChanges_git_create_only"
         CHECK ("kind" <> 'git' OR "operation" = 'create')`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, 'LOCK TABLE "worktrees" IN SHARE MODE');
  const [{ live } = { live: 0 }] = await sequelize.query<{ live: number }>(
    `SELECT count(*)::int AS "live" FROM "worktrees" WHERE "status" IN ${LIVE}`,
    { type: QueryTypes.SELECT, transaction },
  );
  if (live > 0) {
    throw new Error(
      `Cannot roll back migration 68: ${live} ${live === 1 ? 'worktree is' : 'worktrees are'} still live (active or needsAttention). ` +
        'Remove them with worktree_remove or DELETE /api/v1/worktrees/:id first, then roll back again, and only then deploy the older code.',
    );
  }
  await run(transaction, 'LOCK TABLE "libraryChanges" IN SHARE ROW EXCLUSIVE MODE');
  const removed = await sequelize.query<{ id: number }>(
    `DELETE FROM "libraryChanges" WHERE "kind" = 'git' RETURNING "id"`,
    { type: QueryTypes.SELECT, transaction },
  );
  if (removed.length > 0) {
    console.log(`Migration 68 down: deleted ${removed.length} git change requests`);
  }
  await run(
    transaction,
    `ALTER TABLE "libraryChanges"
       DROP CONSTRAINT "libraryChanges_git_create_only",
       DROP CONSTRAINT "libraryChanges_kind_check",
       ADD CONSTRAINT "libraryChanges_kind_check"
         CHECK ("kind" IN ('agent', 'rule', 'runbook', 'role', 'project', 'org'))`,
  );
  await run(transaction, `ALTER TABLE "hubSettings" DROP COLUMN "worktreeIdleDays"`);
  await run(transaction, `ALTER TABLE "projects" DROP COLUMN "gitApproval"`);
  await run(transaction, `DROP TABLE "worktrees"`);
};
