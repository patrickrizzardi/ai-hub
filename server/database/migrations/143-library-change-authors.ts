import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * One Library change request per item, with every author on it (card #1486; modules/library/
 * changes.ts, changeFold.ts, shared/validation/LibraryChange.ts).
 *
 * libraryChangeAuthors: who contributed to a request, oldest first. A request that several agents
 * (or one agent several times) wrote to is folded into the one pending card for the item, and each
 * contribution is a row here: the agent, the session that wrote it (the one told when the card has
 * to be redone), its reason, and `askedAt`, set when the hub sent that session the card back to redo
 * (clash below), null otherwise. libraryChanges.proposerAgentId, proposerSessionId and reason stay
 * and hold the latest author's, so what reads them still works. Keys carry userId as libraryChanges'
 * do (a contribution names only the user's own agent and session); deleting the agent or the session
 * nulls only its own column, deleting the request or the user deletes the rows. ("changeId") serves
 * the card's author list and the cascade; ("proposerAgentId") the per-agent cap on pending requests
 * (an agent counts for every pending card it is an author of) and the SET NULL from agents;
 * ("proposerSessionId") the SET NULL from sessions.
 *
 * libraryChanges.clash: null while the card can be approved. Set (JSON { text, since, redoable })
 * when an approval found that the item changed under the card in a way the card's changes cannot be
 * reapplied to: the card is then that cannot be approved, and its authors are asked to write it again
 * (redoable) or, when no one can redo it (the item is gone), it can only be dismissed.
 *
 * Backfill, the only data written: one author row per existing request, from that request's own
 * agent, session, reason and createdAt. Nothing existing is changed or removed.
 *
 * The down drops the authors table and the column: every contribution beyond the one libraryChanges
 * still holds (the latest author's) is lost, and a card's clash with it. Nothing else is touched.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "libraryChangeAuthors" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "changeId" BIGINT NOT NULL,
       "proposerAgentId" BIGINT,
       "proposerSessionId" UUID,
       "reason" TEXT NOT NULL,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "askedAt" TIMESTAMP WITH TIME ZONE,
       CONSTRAINT "libraryChangeAuthors_change_fkey" FOREIGN KEY ("changeId", "userId")
         REFERENCES "libraryChanges" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "libraryChangeAuthors_agent_fkey" FOREIGN KEY ("proposerAgentId", "userId")
         REFERENCES "agents" ("id", "userId") ON DELETE SET NULL ("proposerAgentId") ON UPDATE CASCADE,
       CONSTRAINT "libraryChangeAuthors_session_fkey" FOREIGN KEY ("proposerSessionId", "userId")
         REFERENCES "sessions" ("id", "userId") ON DELETE SET NULL ("proposerSessionId") ON UPDATE CASCADE
     )`,
  );
  await run(
    transaction,
    `CREATE INDEX "libraryChangeAuthors_changeId" ON "libraryChangeAuthors" ("changeId")`,
  );
  await run(
    transaction,
    `CREATE INDEX "libraryChangeAuthors_proposerAgentId" ON "libraryChangeAuthors" ("proposerAgentId")`,
  );
  await run(
    transaction,
    `CREATE INDEX "libraryChangeAuthors_proposerSessionId" ON "libraryChangeAuthors" ("proposerSessionId")`,
  );
  await run(
    transaction,
    `INSERT INTO "libraryChangeAuthors"
       ("userId", "changeId", "proposerAgentId", "proposerSessionId", "reason", "createdAt")
     SELECT "userId", "id", "proposerAgentId", "proposerSessionId", "reason", "createdAt"
     FROM "libraryChanges" ORDER BY "id"`,
  );
  await run(transaction, `ALTER TABLE "libraryChanges" ADD COLUMN "clash" JSONB`);
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `ALTER TABLE "libraryChanges" DROP COLUMN "clash"`);
  await run(transaction, `DROP TABLE "libraryChangeAuthors"`);
};
