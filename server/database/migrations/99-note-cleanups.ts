import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Notes cleanup proposals (server/modules/notes/cleanups.ts, shared/validation/NoteCleanup.ts):
 * the owner starts a session of an over-budget agent that proposes which of its notes to archive,
 * merge or narrow, and the owner approves or rejects the whole proposal. Only a table is added; no
 * existing row is read, rewritten or removed.
 *
 *  - noteCleanups: one row per proposal, made when the cleanup session starts (status 'started',
 *    no changes yet) and filled by the agent's propose_notes_cleanup call ('open'). The owner then
 *    decides it ('approved' or 'rejected'), or an approval that found a listed note changed is
 *    'refused' and applies nothing. `changes` is the list of archive, merge and narrow changes as
 *    the proposal validated them; `noteVersions` maps each touched note's id to its `version` at
 *    proposal time, which approval compares under a row lock. `budgetBefore`, `budgetAfter` and
 *    `budgetTokens` are the agent's always-on use before and after the changes and its budget, for
 *    the Inbox's "now 539/500, after 443/500" (null until proposed).
 *  - `sessionId` names the cleanup session. It is minted before the session row exists (the row is
 *    needed first so the session is served the proposal tool), so it carries no key to sessions;
 *    a session is never deleted once it has run.
 *  - at most one proposal per agent and project is 'started' or 'open' at a time (the partial
 *    unique index; a session with no project, projectId null, counts as one project), so a second
 *    start returns the running session.
 *
 * The composite keys carry userId like every key between owned rows. Deleting an agent or a project
 * deletes its proposals. The down drops the table and with it every proposal.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "noteCleanups" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
       "agentId" BIGINT NOT NULL,
       "projectId" BIGINT,
       "sessionId" UUID NOT NULL,
       "status" TEXT NOT NULL CHECK ("status" IN ('started', 'open', 'approved', 'rejected', 'refused')),
       "summary" TEXT,
       "changes" JSONB NOT NULL DEFAULT '[]'::jsonb,
       "noteVersions" JSONB NOT NULL DEFAULT '{}'::jsonb,
       "budgetBefore" INTEGER CHECK ("budgetBefore" >= 0),
       "budgetAfter" INTEGER CHECK ("budgetAfter" >= 0),
       "budgetTokens" INTEGER CHECK ("budgetTokens" >= 0),
       "refusal" TEXT,
       "proposedAt" TIMESTAMP WITH TIME ZONE,
       "decidedAt" TIMESTAMP WITH TIME ZONE,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "noteCleanups_agent_fkey" FOREIGN KEY ("agentId", "userId")
         REFERENCES "agents" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "noteCleanups_project_fkey" FOREIGN KEY ("projectId", "userId")
         REFERENCES "projects" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
  await run(
    transaction,
    `CREATE UNIQUE INDEX "noteCleanups_running_key"
       ON "noteCleanups" ("userId", "agentId", COALESCE("projectId", 0))
       WHERE "status" IN ('started', 'open')`,
  );
  // the proposal tool's lookup by session, and the Inbox's list by user
  await run(
    transaction,
    `CREATE INDEX "noteCleanups_sessionId_idx" ON "noteCleanups" ("sessionId")`,
  );
  await run(transaction, `CREATE INDEX "noteCleanups_userId_idx" ON "noteCleanups" ("userId")`);
  // serves the cascades from agents and projects
  await run(transaction, `CREATE INDEX "noteCleanups_agentId_idx" ON "noteCleanups" ("agentId")`);
  await run(
    transaction,
    `CREATE INDEX "noteCleanups_projectId_idx" ON "noteCleanups" ("projectId") WHERE "projectId" IS NOT NULL`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `DROP TABLE "noteCleanups"`);
};
