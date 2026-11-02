import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * A library change request may be for the org chart (write_org: several edits to the owner's chart
 * as one request; docs/org-write-design.md). The up widens the kind check of libraryChanges
 * (migration 56's libraryChanges_kind_check) to take 'org', under the same name, and adds
 * libraryChanges_org_update_only: an org request is only ever an update of the user's one chart
 * (its targetId the user's id). No tool creates or deletes a chart. The up touches no row.
 *
 * The down drops the new check and narrows the kind check again, which no org request may survive.
 * So it first deletes every request of kind 'org', pending or decided, and says how many in its
 * log. An org request is only ever replaced by another org request, so the delete (and the
 * replacedById cascade it sets off) removes no request of another kind. The seats and lines those
 * requests made stay: the chart is the owner's, not the request's. Roll back in this order: deploy
 * the older code first, which neither makes nor shows org requests, then run the down.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "libraryChanges"
       DROP CONSTRAINT "libraryChanges_kind_check",
       ADD CONSTRAINT "libraryChanges_kind_check"
         CHECK ("kind" IN ('agent', 'rule', 'runbook', 'role', 'project', 'org')),
       ADD CONSTRAINT "libraryChanges_org_update_only"
         CHECK ("kind" <> 'org' OR "operation" = 'update')`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  const removed = await sequelize.query<{ id: number }>(
    `DELETE FROM "libraryChanges" WHERE "kind" = 'org' RETURNING "id"`,
    { type: QueryTypes.SELECT, transaction },
  );
  if (removed.length > 0) {
    console.log(`Migration 57 down: deleted ${removed.length} org change requests`);
  }
  await sequelize.query(
    `ALTER TABLE "libraryChanges"
       DROP CONSTRAINT "libraryChanges_org_update_only",
       DROP CONSTRAINT "libraryChanges_kind_check",
       ADD CONSTRAINT "libraryChanges_kind_check"
         CHECK ("kind" IN ('agent', 'rule', 'runbook', 'role', 'project'))`,
    { transaction },
  );
};
