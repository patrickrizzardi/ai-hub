import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * A library change request may be for a project (write_project: a new one-line description for one
 * of the owner's projects; shared/validation/LibraryChange.ts). The up widens the kind check of
 * libraryChanges (migration 51's libraryChanges_kind_check) to take 'project', under the same name,
 * and adds libraryChanges_project_update_only: a project request is only ever an update. No tool
 * creates or deletes a project by request. Where a project lives decides what code an agent runs,
 * so that stays the owner's alone, and the check keeps a row that says otherwise out of the table.
 * The up touches no row.
 *
 * The down drops the new check and narrows the kind check again, which no project request may
 * survive. So it first deletes every request of kind 'project', pending or decided, and says how
 * many in its log. A project request is only ever replaced by another project request, so the
 * delete (and the replacedById cascade it sets off) removes no request of another kind. The
 * descriptions those requests set stay: the project is the owner's row, not the request's. Roll
 * back in this order: deploy the older code first, which neither makes nor shows project requests,
 * then run the down.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "libraryChanges"
       DROP CONSTRAINT "libraryChanges_kind_check",
       ADD CONSTRAINT "libraryChanges_kind_check"
         CHECK ("kind" IN ('agent', 'rule', 'runbook', 'role', 'project')),
       ADD CONSTRAINT "libraryChanges_project_update_only"
         CHECK ("kind" <> 'project' OR "operation" = 'update')`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  const removed = await sequelize.query<{ id: number }>(
    `DELETE FROM "libraryChanges" WHERE "kind" = 'project' RETURNING "id"`,
    { type: QueryTypes.SELECT, transaction },
  );
  if (removed.length > 0) {
    console.log(`Migration 56 down: deleted ${removed.length} project change requests`);
  }
  await sequelize.query(
    `ALTER TABLE "libraryChanges"
       DROP CONSTRAINT "libraryChanges_project_update_only",
       DROP CONSTRAINT "libraryChanges_kind_check",
       ADD CONSTRAINT "libraryChanges_kind_check"
         CHECK ("kind" IN ('agent', 'rule', 'runbook', 'role'))`,
    { transaction },
  );
};
