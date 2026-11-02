import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * A library change request may be for a role (write_role: a new role, or a new name for one;
 * shared/validation/LibraryChange.ts). The up widens the kind check of libraryChanges (migration 50,
 * where it was written inline and so is named libraryChanges_kind_check) to take 'role', under the
 * same name. It touches no row.
 *
 * The down narrows the check again, which no role request may survive, so it first deletes every
 * request of kind 'role', pending or decided, and says how many in its log. A role request is only
 * ever replaced by another role request, so the delete (and the replacedById cascade it sets off)
 * removes no request of another kind. The roles those requests made or renamed stay: a role is
 * the owner's row, not the request's. Roll back in this order: deploy the older code first, which
 * neither makes nor shows role requests, then run the down.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "libraryChanges"
       DROP CONSTRAINT "libraryChanges_kind_check",
       ADD CONSTRAINT "libraryChanges_kind_check"
         CHECK ("kind" IN ('agent', 'rule', 'runbook', 'role'))`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  const removed = await sequelize.query<{ id: number }>(
    `DELETE FROM "libraryChanges" WHERE "kind" = 'role' RETURNING "id"`,
    { type: QueryTypes.SELECT, transaction },
  );
  if (removed.length > 0) {
    console.log(`Migration 51 down: deleted ${removed.length} role change requests`);
  }
  await sequelize.query(
    `ALTER TABLE "libraryChanges"
       DROP CONSTRAINT "libraryChanges_kind_check",
       ADD CONSTRAINT "libraryChanges_kind_check"
         CHECK ("kind" IN ('agent', 'rule', 'runbook'))`,
    { transaction },
  );
};
