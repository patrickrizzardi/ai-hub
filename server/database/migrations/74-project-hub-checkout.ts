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
 * Adds one column with a constant default, so no row is rewritten. The down drops it, and with it
 * the record of which folders were converted; the folders and the hub repositories stay as they are.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "projects" ADD COLUMN "hubCheckout" BOOLEAN NOT NULL DEFAULT false`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query('ALTER TABLE "projects" DROP COLUMN "hubCheckout"', { transaction });
};
