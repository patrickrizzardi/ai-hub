import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * projects."hubCheckout": whether the project's shared folder (its workspacePath) is the hub's own
 * read-only checkout of its default branch, made from the hub-owned repository
 * (WORKTREES_ROOT/.repos/<id>.git; server/modules/worktrees/shared.ts), rather than a folder an
 * agent could write. For a project with no GitHub address it also says that the hub repository is
 * where the project's branches live. Every project made from now on is made that way and inserted
 * with true; a project made before starts false and is turned over by the conversion step the
 * owner runs (server/modules/projects/convert.ts, `bun run workspaces:convert`), which sets it once
 * the folder is rebuilt.
 *
 * Adds one column with a constant default, so no row is rewritten. The down refuses while any
 * project is converted, saying how many: the older code would take a converted folder for an
 * agent's writable workspace, and would never see the branches a project with no GitHub repository
 * keeps only in its hub repository. With none converted it drops the column.
 */

// The down's refusal, word for word (the migration's step checks it).
export const downRefusal = (converted: number): string =>
  `Cannot roll back migration 74: ${converted} ${converted === 1 ? 'project is' : 'projects are'} converted to the hub's layout (hubCheckout). ` +
  "The older code would treat their read-only checkouts as agents' workspaces and lose sight of branches kept only in the hub repositories. " +
  'Put those folders back as the older code expects and set hubCheckout to false on them first, then roll back again.';
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "projects" ADD COLUMN "hubCheckout" BOOLEAN NOT NULL DEFAULT false`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query('LOCK TABLE "projects" IN SHARE MODE', { transaction });
  const [{ converted } = { converted: 0 }] = await sequelize.query<{ converted: number }>(
    `SELECT count(*)::int AS "converted" FROM "projects" WHERE "hubCheckout"`,
    { type: QueryTypes.SELECT, transaction },
  );
  if (converted > 0) throw new Error(downRefusal(converted));
  await sequelize.query('ALTER TABLE "projects" DROP COLUMN "hubCheckout"', { transaction });
};
