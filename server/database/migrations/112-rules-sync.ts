import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The two-way sync of a project's rules with its repository's `.claude/rules/` folder
 * (server/modules/rulesSync/). Only tables are added; no existing row is read, rewritten or removed.
 *
 *  - ruleSyncFiles: one row per synced path of a project. `path` is the rule's identity once it is
 *    synced: written at the rule's first export and never moved. `ruleId` is the project rule at
 *    that path, null once the rule is deleted (or left the project), so the sync can still delete
 *    the file. `syncedText` is what the hub and the default branch last agreed on, null before the
 *    first agreement. The conflict columns are the sync's open question to the owner about the
 *    path: `conflictKind` says which question ('conflict': both sides changed; 'unimportable': a
 *    file the hub cannot take in), `conflictTaskId` is the Inbox card asking it (null when the card
 *    is deleted), `conflictHubText` and `conflictFileText` are the two texts the card showed, and
 *    `conflictWithdrawn` is set when the owner moved the card on without deciding, so the same
 *    question is not asked again until one of the texts changes.
 *  - ruleSyncProjects: the pull request branch a project's hub changes are collected on while its
 *    pull request is open, and the pull request's number (null between the push and the pull
 *    request's creation). No row means the next change starts a new branch.
 *
 * A project's delete deletes both tables' rows; a rule's or card's delete only empties the column.
 * The down drops both tables, and with them the sync's memory: the next sync of a project would
 * read every file again as new.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "ruleSyncFiles" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "projectId" BIGINT NOT NULL,
       "ruleId" BIGINT,
       "path" TEXT NOT NULL CHECK ("path" LIKE '.claude/rules/%.md'),
       "syncedText" TEXT,
       "conflictKind" TEXT CHECK ("conflictKind" IN ('conflict', 'unimportable')),
       "conflictTaskId" BIGINT,
       "conflictHubText" TEXT,
       "conflictFileText" TEXT,
       "conflictWithdrawn" BOOLEAN NOT NULL DEFAULT false,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "ruleSyncFiles_path_key" UNIQUE ("projectId", "path"),
       CONSTRAINT "ruleSyncFiles_project_fkey" FOREIGN KEY ("projectId", "userId")
         REFERENCES "projects" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "ruleSyncFiles_rule_fkey" FOREIGN KEY ("ruleId")
         REFERENCES "rules" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
       CONSTRAINT "ruleSyncFiles_task_fkey" FOREIGN KEY ("conflictTaskId")
         REFERENCES "tasks" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
       CONSTRAINT "ruleSyncFiles_conflict_check" CHECK (
         "conflictKind" IS NOT NULL
         OR ("conflictTaskId" IS NULL AND "conflictHubText" IS NULL
             AND "conflictFileText" IS NULL AND NOT "conflictWithdrawn"))
     )`,
  );
  // one record per rule in a project: a rule that left the project and came back finds its path
  await run(
    transaction,
    `CREATE UNIQUE INDEX "ruleSyncFiles_rule_key" ON "ruleSyncFiles" ("projectId", "ruleId")
       WHERE "ruleId" IS NOT NULL`,
  );
  // the cascades from rules, cards and users
  await run(
    transaction,
    `CREATE INDEX "ruleSyncFiles_ruleId_idx" ON "ruleSyncFiles" ("ruleId") WHERE "ruleId" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE INDEX "ruleSyncFiles_conflictTaskId_idx" ON "ruleSyncFiles" ("conflictTaskId")
       WHERE "conflictTaskId" IS NOT NULL`,
  );
  await run(transaction, `CREATE INDEX "ruleSyncFiles_userId_idx" ON "ruleSyncFiles" ("userId")`);

  await run(
    transaction,
    `CREATE TABLE "ruleSyncProjects" (
       "projectId" BIGINT PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "branch" TEXT NOT NULL CHECK (length("branch") BETWEEN 1 AND 200),
       "prNumber" INTEGER CHECK ("prNumber" >= 1),
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "ruleSyncProjects_project_fkey" FOREIGN KEY ("projectId", "userId")
         REFERENCES "projects" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
  await run(
    transaction,
    `CREATE INDEX "ruleSyncProjects_userId_idx" ON "ruleSyncProjects" ("userId")`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `DROP TABLE "ruleSyncProjects"`);
  await run(transaction, `DROP TABLE "ruleSyncFiles"`);
};
