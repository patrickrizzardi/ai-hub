import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * projects.gitApprovals.merge from a boolean to three states, the owner's choice of when a merge
 * into the base branch asks them (shared/validation/Project.ts; the gate is modules/autoMerge/
 * autoMerge.ts):
 *   'always'  asks every time (what true meant),
 *   'gated'   asks unless the hub's door verdict at the pull request's current head is
 *             wouldAutoMerge,
 *   'never'   runs at once (what false meant).
 * Existing true becomes 'gated', so an existing project that waited for every merge now lets
 * through only a verdict that needs nothing from the owner, and a project that is not ready still
 * waits; false becomes 'never'. A new project starts 'gated'.
 *
 * What the database refuses by itself (projects_gitApprovals_check, redefined here): anything but
 * an object holding exactly the six keys, merge one of the three strings and the other five JSON
 * booleans. The column default has merge 'gated'.
 *
 * The down maps 'always' and 'gated' to true (both waited for the owner under the older code, the
 * safe side) and 'never' to false, and puts the booleans-only check and default back as migration
 * 147 made them. Roll back in this order: deploy the older code first, then run the down.
 */

const KEYS = ['push', 'prCreate', 'issueCreate', 'merge', 'worktreeRemove', 'workflowDispatch'];
const BOOLEAN_KEYS = KEYS.filter((key) => key !== 'merge');

const keysOf = `ARRAY[${KEYS.map((key) => `'${key}'`).join(', ')}]`;

// One boolean key; the CASE in the check keeps jsonb_typeof from running on anything but an object.
const isBoolean = (key: string): string => `jsonb_typeof("gitApprovals" -> '${key}') = 'boolean'`;

const checkOf = (mergeCondition: string): string =>
  `CHECK (
     CASE WHEN jsonb_typeof("gitApprovals") = 'object'
       THEN "gitApprovals" ?& ${keysOf}
         AND ("gitApprovals" - ${keysOf}) = '{}'::jsonb
         AND ${BOOLEAN_KEYS.map(isBoolean).join(' AND ')}
         AND ${mergeCondition}
       ELSE false
     END)`;

const defaultOf = (merge: string): string =>
  `jsonb_build_object('push', false, 'prCreate', false, 'issueCreate', false, 'merge', ${merge}, 'worktreeRemove', true, 'workflowDispatch', true)`;

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `SET LOCAL lock_timeout = '10s'`);
  await run(transaction, `ALTER TABLE "projects" DROP CONSTRAINT "projects_gitApprovals_check"`);
  await run(
    transaction,
    `UPDATE "projects" SET "gitApprovals" = jsonb_set("gitApprovals", '{merge}',
       CASE WHEN ("gitApprovals" -> 'merge') = 'true'::jsonb THEN '"gated"'::jsonb ELSE '"never"'::jsonb END)`,
  );
  await run(
    transaction,
    `ALTER TABLE "projects" ALTER COLUMN "gitApprovals" SET DEFAULT ${defaultOf(`'gated'::text`)}`,
  );
  await run(
    transaction,
    `ALTER TABLE "projects" ADD CONSTRAINT "projects_gitApprovals_check" ${checkOf(
      `jsonb_typeof("gitApprovals" -> 'merge') = 'string' AND ("gitApprovals" ->> 'merge') IN ('always', 'gated', 'never')`,
    )}`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `SET LOCAL lock_timeout = '10s'`);
  await run(transaction, `ALTER TABLE "projects" DROP CONSTRAINT "projects_gitApprovals_check"`);
  await run(
    transaction,
    `UPDATE "projects" SET "gitApprovals" = jsonb_set("gitApprovals", '{merge}',
       CASE WHEN ("gitApprovals" ->> 'merge') = 'never' THEN 'false'::jsonb ELSE 'true'::jsonb END)`,
  );
  await run(
    transaction,
    `ALTER TABLE "projects" ALTER COLUMN "gitApprovals" SET DEFAULT ${defaultOf('true')}`,
  );
  await run(
    transaction,
    `ALTER TABLE "projects" ADD CONSTRAINT "projects_gitApprovals_check" ${checkOf(isBoolean('merge'))}`,
  );
};
