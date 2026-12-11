import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * What the hub did about turning a project's manifest checks on as GitHub's required status checks
 * (modules/requiredChecks/): one row per project, the set of check names it last tried for and how
 * that went. The setter runs again only when the project's manifest names a different set (or the
 * default branch is another), so a refusal by GitHub (a free private repository, no admin rights)
 * is recorded here and never retried. Only a table is added; no existing row is read, rewritten or
 * removed. Deleting a project deletes its row; the down drops the table.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "projectRequiredChecks" (
       "userId" BIGINT NOT NULL,
       "projectId" BIGINT NOT NULL,
       "branch" TEXT NOT NULL,
       "checkNames" JSONB NOT NULL,
       "outcome" TEXT NOT NULL,
       "detail" TEXT NOT NULL,
       "attemptedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "projectRequiredChecks_pkey" PRIMARY KEY ("projectId"),
       CONSTRAINT "projectRequiredChecks_outcome_check"
         CHECK ("outcome" IN ('set', 'refused', 'unconfirmed')),
       CONSTRAINT "projectRequiredChecks_checkNames_check"
         CHECK (jsonb_typeof("checkNames") = 'array' AND jsonb_array_length("checkNames") >= 1),
       CONSTRAINT "projectRequiredChecks_project_fkey" FOREIGN KEY ("projectId", "userId")
         REFERENCES "projects" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `DROP TABLE "projectRequiredChecks"`);
};
