import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * What a worker's run of a card reads and leaves (server/modules/board/execution.ts): two nullable
 * columns on tasks, both written by the hub alone.
 *
 * tasks.baseCommit: the commit the project's default branch was on when planning filed the card
 * (40 hex digits). At accept the hub lists the cited paths changed between it and the branch's tip
 * today. Null for every card from before this migration, for a card not filed by planning, and for
 * one filed in a project with no readable repository; the accept then says it cannot tell.
 *
 * tasks.claims: the JSON array of { criterion, evidence } a worker passes when it moves a card that
 * has an exit test to needsReview or done, one entry per done criterion (for a spike, one finding
 * per exit question). Null until a card is finished that way, so every card from before this
 * migration stays null.
 *
 * Two columns and two checks, nothing existing is touched. The checks keep baseCommit a full sha and
 * claims an array, so a reader never meets a short sha, a bare string or an object. The down drops
 * both columns and with them every stored baseCommit and claim.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "tasks" ADD COLUMN "baseCommit" TEXT, ADD COLUMN "claims" JSONB,
       ADD CONSTRAINT "tasks_baseCommit_sha" CHECK ("baseCommit" IS NULL OR "baseCommit" ~ '^[0-9a-f]{40}$'),
       ADD CONSTRAINT "tasks_claims_array" CHECK ("claims" IS NULL OR jsonb_typeof("claims") = 'array')`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "tasks" DROP CONSTRAINT "tasks_baseCommit_sha", DROP CONSTRAINT "tasks_claims_array",
       DROP COLUMN "baseCommit", DROP COLUMN "claims"`,
  );
};
