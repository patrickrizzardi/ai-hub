import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The dry-run door verdict of a pull request at one head commit (server/modules/doorVerdict/): one
 * row per (project, pull request, head SHA). A new push is a new row and leaves the older heads' as
 * they were; asking again for the same head replaces that row, since CI and drives change under one
 * commit.
 *  - verdict: needsChief, wouldAutoMerge or noProof. Nothing ever merges on it.
 *  - reasons: the list of {kind, text, subjects} the verdict gives, what a reader sees without
 *    opening the diff.
 *  - inputs: what the verdict read (changed files, labels, CI checks, feature-map entry ids, the
 *    drives), so a stored verdict can be explained without recomputing it.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "prDoorVerdicts" (
       "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
       "userId" BIGINT NOT NULL,
       "projectId" BIGINT NOT NULL,
       "prNumber" INTEGER NOT NULL,
       "headSha" TEXT NOT NULL,
       "verdict" TEXT NOT NULL,
       "reasons" JSONB NOT NULL DEFAULT '[]',
       "inputs" JSONB NOT NULL DEFAULT '{}',
       "computedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "prDoorVerdicts_verdict_check" CHECK (
         "verdict" IN ('needsChief', 'wouldAutoMerge', 'noProof')),
       CONSTRAINT "prDoorVerdicts_prNumber_check" CHECK ("prNumber" >= 1),
       CONSTRAINT "prDoorVerdicts_headSha_check" CHECK ("headSha" ~ '^[0-9a-f]{40,64}$'),
       CONSTRAINT "prDoorVerdicts_reasons_check" CHECK (jsonb_typeof("reasons") = 'array'),
       CONSTRAINT "prDoorVerdicts_inputs_check" CHECK (jsonb_typeof("inputs") = 'object'),
       CONSTRAINT "prDoorVerdicts_head_key" UNIQUE ("projectId", "prNumber", "headSha"),
       CONSTRAINT "prDoorVerdicts_user_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id")
         ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "prDoorVerdicts_project_fkey" FOREIGN KEY ("projectId", "userId")
         REFERENCES "projects" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `DROP TABLE "prDoorVerdicts"`);
};
