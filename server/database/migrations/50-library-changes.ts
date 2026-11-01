import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * libraryChanges: a change to the owner's library that an agent proposed with write_agent,
 * write_rule or write_runbook and that waits for the owner's decision (shared/validation/
 * LibraryChange.ts, modules/library/changes.ts). Nothing in the library changes until the owner
 * approves; the approval applies `proposed` and marks the row approved in one transaction.
 *
 * `base` is the item's fields when the change was proposed, null for a create; `proposed` every
 * field the item will have once applied; both are the field set of the item's REST update.
 * changedFields names the fields that differ, worked out once when the row is written so the list
 * reads no JSON. targetId is the agent, rule or runbook changed; a create has none until it is
 * approved, then the item it made. It has no foreign key, since it points into one of three
 * tables: an item deleted since leaves the row, and an approval refuses it.
 *
 * A request is pending until the owner approves or rejects it, or until the same agent proposes
 * again for the same item (for a create, the same name): the newer request then replaces it, its
 * status becomes 'replaced' and replacedById names the newer one. The key on replacedById carries
 * userId, so a request is only ever replaced by one of the same user's.
 *
 * Owned by its user like a model call (migration 21): the keys to the proposing agent and session
 * carry userId (agents_id_userId_key of migration 5, sessions_id_userId_key of migration 19), so a
 * request can only name the user's own. Deleting that agent or session nulls only its own column,
 * so the owner can still decide what it proposed; deleting the user deletes the rows.
 *
 * What the database refuses on its own: a kind, operation or status outside its list; an update
 * with no target or no base, or a create with a base; a decided row with no decidedAt, or a pending
 * one with one; a replaced row without the request that replaced it, or any other row with one.
 *
 * ("userId", "status", "createdAt") serves the Inbox list, newest first, and the cascade from
 * users; ("proposerAgentId", "status") the per-agent cap on pending requests and the SET NULL from
 * agents; ("proposerSessionId") the SET NULL from sessions; ("replacedById") the key's cascade,
 * which only a user's delete, taking every request of theirs, sets off. The down drops the table,
 * and with it every request and its replacedById, pending or decided; nothing else is touched.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `CREATE TABLE "libraryChanges" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "proposerSessionId" UUID,
       "proposerAgentId" BIGINT,
       "kind" TEXT NOT NULL CHECK ("kind" IN ('agent', 'rule', 'runbook')),
       "operation" TEXT NOT NULL CHECK ("operation" IN ('create', 'update')),
       "targetId" BIGINT,
       "base" JSONB,
       "proposed" JSONB NOT NULL,
       "changedFields" TEXT[] NOT NULL DEFAULT '{}',
       "reason" TEXT NOT NULL,
       "status" TEXT NOT NULL DEFAULT 'pending'
         CHECK ("status" IN ('pending', 'approved', 'rejected', 'replaced')),
       "decisionNote" TEXT,
       "applyError" TEXT,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "decidedAt" TIMESTAMP WITH TIME ZONE,
       "replacedById" BIGINT,
       CONSTRAINT "libraryChanges_id_userId_key" UNIQUE ("id", "userId"),
       CONSTRAINT "libraryChanges_update_has_target" CHECK (
         "operation" <> 'update' OR ("targetId" IS NOT NULL AND "base" IS NOT NULL)),
       CONSTRAINT "libraryChanges_create_has_no_base" CHECK (
         "operation" <> 'create' OR "base" IS NULL),
       CONSTRAINT "libraryChanges_decided_at" CHECK (
         ("status" = 'pending') = ("decidedAt" IS NULL)),
       CONSTRAINT "libraryChanges_replaced_by" CHECK (
         ("status" = 'replaced') = ("replacedById" IS NOT NULL)),
       CONSTRAINT "libraryChanges_user_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id")
         ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "libraryChanges_agent_fkey" FOREIGN KEY ("proposerAgentId", "userId")
         REFERENCES "agents" ("id", "userId") ON DELETE SET NULL ("proposerAgentId") ON UPDATE CASCADE,
       CONSTRAINT "libraryChanges_session_fkey" FOREIGN KEY ("proposerSessionId", "userId")
         REFERENCES "sessions" ("id", "userId") ON DELETE SET NULL ("proposerSessionId") ON UPDATE CASCADE,
       CONSTRAINT "libraryChanges_replaced_by_fkey" FOREIGN KEY ("replacedById", "userId")
         REFERENCES "libraryChanges" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
    { transaction },
  );
  await sequelize.query(
    `CREATE INDEX "libraryChanges_userId_status_createdAt"
       ON "libraryChanges" ("userId", "status", "createdAt")`,
    { transaction },
  );
  await sequelize.query(
    `CREATE INDEX "libraryChanges_proposerAgentId_status"
       ON "libraryChanges" ("proposerAgentId", "status")`,
    { transaction },
  );
  await sequelize.query(
    `CREATE INDEX "libraryChanges_proposerSessionId" ON "libraryChanges" ("proposerSessionId")`,
    { transaction },
  );
  await sequelize.query(
    `CREATE INDEX "libraryChanges_replacedById" ON "libraryChanges" ("replacedById")`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query('DROP TABLE "libraryChanges"', { transaction });
};
