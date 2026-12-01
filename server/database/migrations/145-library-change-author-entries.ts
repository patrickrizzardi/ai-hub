import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * What each author of a Library change request proposed, kept apart from the card's merged result
 * (modules/library/changeReplace.ts, changeAuthors.ts).
 *
 * libraryChangeAuthors."entry": JSON { base, proposed, given } of that one contribution: `base` the
 * item as the author read it (null for a create), `proposed` the item with only its fields applied,
 * `given` the names of the fields it set (null: all of them). A proposal from the same job as an
 * author of the pending card replaces that job's contribution, and the card is rebuilt from the
 * item as it is now plus the contributions of the other jobs, so each has to be kept whole. Null
 * only for a contribution that left no entry (a kind that is not folded, a delete).
 *
 * Backfill, the only data written: every existing author row of a request that merges (a rule,
 * runbook, role, agent, project or the org chart) gets the request's own base and proposed as its
 * entry, `given` null. A card that was folded into before this has its merged result as each of its
 * authors' entry, which re-merges to the same result. Nothing existing is changed or removed.
 *
 * The down drops the column: the contributions' own proposals are lost, the cards stay as they are.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `ALTER TABLE "libraryChangeAuthors" ADD COLUMN "entry" JSONB`);
  await run(
    transaction,
    `UPDATE "libraryChangeAuthors" AS "author"
     SET "entry" = jsonb_build_object('base', "change"."base", 'proposed', "change"."proposed", 'given', NULL)
     FROM "libraryChanges" AS "change"
     WHERE "change"."id" = "author"."changeId" AND "change"."userId" = "author"."userId"
       AND "change"."operation" <> 'delete'
       AND "change"."kind" IN ('rule', 'runbook', 'role', 'agent', 'project', 'org')`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `ALTER TABLE "libraryChangeAuthors" DROP COLUMN "entry"`);
};
