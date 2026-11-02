import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * A library change request may be a delete (delete_agent, delete_rule, delete_runbook,
 * delete_role; shared/validation/LibraryChange.ts). The up widens the operation check of
 * libraryChanges (migration 50, written inline and so named libraryChanges_operation_check) to take
 * 'delete', and libraryChanges_update_has_target to hold a delete to what it holds an update to: a
 * target and a base, the item as it was when the delete was proposed. `proposed` stays NOT NULL and
 * holds that same snapshot, since nothing is proposed for the item but its removal. Both checks are
 * redefined under their own names. It touches no row.
 *
 * The down narrows both again, which no delete request may survive, so it first deletes every
 * request with operation 'delete', pending or decided, and says how many in its log. A delete
 * request is only ever replaced by another delete request, so the delete (and the replacedById
 * cascade it sets off) removes no request of another operation. The items an approved delete
 * removed stay removed. Roll back in this order: deploy the older code first, which neither makes
 * nor shows delete requests, then run the down.
 */
// Both checks redefined: the operations allowed, and the ones that need a target and a base.
const checks = async (
  transaction: Transaction,
  operations: string,
  targeted: string,
): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "libraryChanges"
       DROP CONSTRAINT "libraryChanges_operation_check",
       ADD CONSTRAINT "libraryChanges_operation_check" CHECK ("operation" IN (${operations})),
       DROP CONSTRAINT "libraryChanges_update_has_target",
       ADD CONSTRAINT "libraryChanges_update_has_target" CHECK (
         ${targeted} OR ("targetId" IS NOT NULL AND "base" IS NOT NULL))`,
    { transaction },
  );
};

export const up = async (transaction: Transaction): Promise<void> => {
  await checks(
    transaction,
    `'create', 'update', 'delete'`,
    `"operation" NOT IN ('update', 'delete')`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  const removed = await sequelize.query<{ id: number }>(
    `DELETE FROM "libraryChanges" WHERE "operation" = 'delete' RETURNING "id"`,
    { type: QueryTypes.SELECT, transaction },
  );
  if (removed.length > 0) {
    console.log(`Migration 53 down: deleted ${removed.length} delete change requests`);
  }
  // migration 50's own two checks, as it wrote them
  await checks(transaction, `'create', 'update'`, `"operation" <> 'update'`);
};
