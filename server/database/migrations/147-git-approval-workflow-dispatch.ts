import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * A sixth switch in projects.gitApprovals: workflowDispatch, for the workflow_dispatch tool (it
 * starts a workflow run, which can be a production deploy). true means the action waits for the
 * owner's approval in the Inbox, false that it runs at once. Every existing project gets true, the
 * default of a new one, so no project's agents can start a run without the owner's say until the
 * owner flips it.
 *
 * What the database refuses by itself (projects_gitApprovals_check, redefined here): anything but
 * an object holding exactly the six keys, each a JSON boolean. The column default gains the key.
 *
 * The down removes the key (the older code knows five switches, and its check refuses six) and
 * puts the five-key check and default back as migration 79 made them. Roll back in this order:
 * deploy the older code first, then run the down.
 */

const FIVE = ['push', 'prCreate', 'issueCreate', 'merge', 'worktreeRemove'];
const SIX = [...FIVE, 'workflowDispatch'];

const keysOf = (keys: ReadonlyArray<string>): string =>
  `ARRAY[${keys.map((key) => `'${key}'`).join(', ')}]`;

// One boolean key; the CASE in the check keeps jsonb_typeof from running on anything but an object.
const isBoolean = (key: string): string => `jsonb_typeof("gitApprovals" -> '${key}') = 'boolean'`;

const checkOf = (keys: ReadonlyArray<string>): string =>
  `CHECK (
     CASE WHEN jsonb_typeof("gitApprovals") = 'object'
       THEN "gitApprovals" ?& ${keysOf(keys)}
         AND ("gitApprovals" - ${keysOf(keys)}) = '{}'::jsonb
         AND ${keys.map(isBoolean).join(' AND ')}
       ELSE false
     END)`;

const defaultOf = (workflowDispatch: boolean): string =>
  `jsonb_build_object('push', false, 'prCreate', false, 'issueCreate', false, 'merge', true, 'worktreeRemove', true${workflowDispatch ? `, 'workflowDispatch', true` : ''})`;

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `SET LOCAL lock_timeout = '10s'`);
  await run(transaction, `ALTER TABLE "projects" DROP CONSTRAINT "projects_gitApprovals_check"`);
  await run(
    transaction,
    `UPDATE "projects" SET "gitApprovals" = "gitApprovals" || '{"workflowDispatch": true}'::jsonb`,
  );
  await run(
    transaction,
    `ALTER TABLE "projects" ALTER COLUMN "gitApprovals" SET DEFAULT ${defaultOf(true)}`,
  );
  await run(
    transaction,
    `ALTER TABLE "projects" ADD CONSTRAINT "projects_gitApprovals_check" ${checkOf(SIX)}`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `SET LOCAL lock_timeout = '10s'`);
  await run(transaction, `ALTER TABLE "projects" DROP CONSTRAINT "projects_gitApprovals_check"`);
  await run(
    transaction,
    `UPDATE "projects" SET "gitApprovals" = "gitApprovals" - 'workflowDispatch'`,
  );
  await run(
    transaction,
    `ALTER TABLE "projects" ALTER COLUMN "gitApprovals" SET DEFAULT ${defaultOf(false)}`,
  );
  await run(
    transaction,
    `ALTER TABLE "projects" ADD CONSTRAINT "projects_gitApprovals_check" ${checkOf(FIVE)}`,
  );
};
