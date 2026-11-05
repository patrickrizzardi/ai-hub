import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * projects.gitApprovals replaces projects.gitApproval (migration 71): one switch per gated git
 * action instead of one for all of them (shared/validation/Project.ts GitApprovalsSchema). Each
 * key is true when that action waits for the owner's approval in the Inbox, false when it runs at
 * once: push, prCreate, issueCreate, merge (pr_merge, and git_merge in a project with no GitHub
 * repository) and worktreeRemove (a removal that would throw away unsaved work).
 *
 * A project made after this starts on the column's default: push, prCreate and issueCreate false,
 * merge and worktreeRemove true. Every existing project keeps exactly what it had: 'ask' (every
 * action waited) turns every switch on, 'auto' (none waited) turns every switch off. Then the old
 * column goes, and its check with it.
 *
 * What the database refuses by itself (projects_gitApprovals_check): anything but an object holding
 * exactly those five keys, each a JSON boolean.
 *
 * The down adds gitApproval back as migration 71 made it and sets it from the switches: 'auto' only
 * when every switch is off, else 'ask', so a project where any action waited goes back to waiting
 * for all of them, never to waiting for none. The mixed sets a project could hold after the up come
 * back as 'ask'. Then gitApprovals goes. Roll back in this order: deploy the older code first,
 * which reads gitApproval, then run the down.
 */

const KEYS = `ARRAY['push', 'prCreate', 'issueCreate', 'merge', 'worktreeRemove']`;

const all = (value: boolean): string =>
  `jsonb_build_object('push', ${value}, 'prCreate', ${value}, 'issueCreate', ${value}, 'merge', ${value}, 'worktreeRemove', ${value})`;

const DEFAULT = `jsonb_build_object('push', false, 'prCreate', false, 'issueCreate', false, 'merge', true, 'worktreeRemove', true)`;

// One boolean key; the CASE below keeps jsonb_typeof from running on anything but an object.
const isBoolean = (key: string): string => `jsonb_typeof("gitApprovals" -> '${key}') = 'boolean'`;

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "projects" ADD COLUMN "gitApprovals" JSONB NOT NULL DEFAULT ${DEFAULT}
       CONSTRAINT "projects_gitApprovals_check" CHECK (
         CASE WHEN jsonb_typeof("gitApprovals") = 'object'
           THEN "gitApprovals" ?& ${KEYS}
             AND ("gitApprovals" - ${KEYS}) = '{}'::jsonb
             AND ${['push', 'prCreate', 'issueCreate', 'merge', 'worktreeRemove'].map(isBoolean).join(' AND ')}
           ELSE false
         END)`,
  );
  await run(
    transaction,
    `UPDATE "projects" SET "gitApprovals" =
       CASE WHEN "gitApproval" = 'auto' THEN ${all(false)} ELSE ${all(true)} END`,
  );
  await run(transaction, `ALTER TABLE "projects" DROP COLUMN "gitApproval"`);
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "projects" ADD COLUMN "gitApproval" TEXT NOT NULL DEFAULT 'ask'
       CONSTRAINT "projects_gitApproval_check" CHECK ("gitApproval" IN ('ask', 'auto'))`,
  );
  await run(
    transaction,
    `UPDATE "projects" SET "gitApproval" = 'auto' WHERE "gitApprovals" = ${all(false)}`,
  );
  await run(transaction, `ALTER TABLE "projects" DROP COLUMN "gitApprovals"`);
};
