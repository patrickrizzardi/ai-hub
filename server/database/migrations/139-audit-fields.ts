import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Audit fields: who last edited a note, who archived it and why, and what a card was blocked on.
 *
 * notes.lastEditedByKind: 'owner' or 'agent', set by every create, edit, archive and restore of a
 * note (server/modules/notes/notes.ts); notes.lastEditedByAgentId: the agent, for 'agent', null for
 * the owner and for an agent deleted since. A note's own agent is the only agent that edits it, so
 * the id repeats notes.agentId; it is kept so the record stands alone. The hub's expiry pass is no
 * edit and leaves both as they were.
 *
 * notes.archivedByKind: 'owner', 'agent' or 'hub' (the expiry pass), with archivedByAgentId for
 * 'agent' and archiveReason (1 to 500 characters, the reason delete_note requires). The owner's
 * archive from the Notes page has no reason, so it stores 'owner' and a null reason. All three are
 * null on a live note, and a restore clears them.
 *
 * taskEvents.blockedBy: 'lead' or 'patrick' on a move into blocked, null on every other event.
 *
 * Existing rows stay as they are: a note written before this migration has no recorded editor and
 * an archived one no recorded archiver or reason (all null, which the API returns as unknown), and a
 * card event from before has no blockedBy. Nothing is guessed, since the hub never stored it. Only
 * columns, checks and a key are added; no row is rewritten or lost.
 *
 * The down drops the columns, with every editor, archiver, reason and blockedBy recorded since.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "notes"
       ADD COLUMN "lastEditedByKind" TEXT,
       ADD COLUMN "lastEditedByAgentId" BIGINT,
       ADD COLUMN "archivedByKind" TEXT,
       ADD COLUMN "archivedByAgentId" BIGINT,
       ADD COLUMN "archiveReason" TEXT,
       ADD CONSTRAINT "notes_lastEditedByKind_check"
         CHECK ("lastEditedByKind" IN ('owner', 'agent')),
       ADD CONSTRAINT "notes_lastEditedByAgent_check"
         CHECK ("lastEditedByAgentId" IS NULL OR "lastEditedByKind" = 'agent'),
       ADD CONSTRAINT "notes_archivedByKind_check"
         CHECK ("archivedByKind" IN ('owner', 'agent', 'hub')),
       ADD CONSTRAINT "notes_archivedByAgent_check"
         CHECK ("archivedByAgentId" IS NULL OR "archivedByKind" = 'agent'),
       ADD CONSTRAINT "notes_archiveReason_check"
         CHECK ("archiveReason" IS NULL OR length("archiveReason") BETWEEN 1 AND 500),
       ADD CONSTRAINT "notes_archiveRecord_check"
         CHECK ("archivedAt" IS NOT NULL
                OR ("archivedByKind" IS NULL AND "archivedByAgentId" IS NULL
                    AND "archiveReason" IS NULL)),
       ADD CONSTRAINT "notes_lastEditedByAgent_fkey"
         FOREIGN KEY ("lastEditedByAgentId", "userId") REFERENCES "agents" ("id", "userId")
         ON DELETE SET NULL ("lastEditedByAgentId") ON UPDATE CASCADE,
       ADD CONSTRAINT "notes_archivedByAgent_fkey"
         FOREIGN KEY ("archivedByAgentId", "userId") REFERENCES "agents" ("id", "userId")
         ON DELETE SET NULL ("archivedByAgentId") ON UPDATE CASCADE`,
  );
  await run(
    transaction,
    `ALTER TABLE "taskEvents"
       ADD COLUMN "blockedBy" TEXT,
       ADD CONSTRAINT "taskEvents_blockedBy_check"
         CHECK ("blockedBy" IS NULL OR ("blockedBy" IN ('lead', 'patrick') AND "toStatus" = 'blocked'))`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `ALTER TABLE "taskEvents" DROP COLUMN "blockedBy"`);
  await run(
    transaction,
    `ALTER TABLE "notes"
       DROP COLUMN "lastEditedByKind", DROP COLUMN "lastEditedByAgentId",
       DROP COLUMN "archivedByKind", DROP COLUMN "archivedByAgentId",
       DROP COLUMN "archiveReason"`,
  );
};
