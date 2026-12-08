import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The kinds of session file, as migrations 88 and 118 made them for images: `user` (the owner's
 * upload, and every file that exists before this migration), `agent` (a file an agent shared with
 * share_file, modules/files/share.ts) and `forward` (a file passed to this session by another
 * session's agent: forward_file or dispatch_agent's attachmentIds, modules/images/pass.ts).
 *
 * Four columns say where a file came from:
 *  - path: where the agent saved a shared file, as it names it; set for `agent` only.
 *  - forwardedFromFileId: the row that was passed on; ON DELETE SET NULL, so deleting the original
 *    (its session going) keeps the copy.
 *  - forwardedBySessionId: the sender's session id as text, with no key, so the tag survives the
 *    sender's deletion.
 *  - forwardedByAgentName: the sender's agent name, for the same reason.
 * sessionFiles_source_check ties source to path and sessionFiles_forward_check ties it to the
 * three forwarded columns, as sessionImages' two checks do.
 *
 * `source` defaults to 'user', which every row that exists keeps, so no row changes. An agent's
 * file never waits for a message (messageId stays null), so the sweep of unsent files
 * (files/store.ts) must leave it alone: the partial index that serves the sweep now names the
 * two kinds that can wait. The down deletes every `agent` file, which the schema before has no
 * place for (a copy that waits for no message would only be swept), and keeps every `forward` copy
 * as the plain row that schema held it as (migration 151: passed files carried no source), so a
 * message that carries a forwarded file keeps it. It then drops the columns, and with them the
 * sender's tag and the link to the original.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  const run = async (sql: string): Promise<unknown> => sequelize.query(sql, { transaction });
  await run(`ALTER TABLE "sessionFiles"
    ADD COLUMN "source" TEXT NOT NULL DEFAULT 'user',
    ADD COLUMN "path" TEXT,
    ADD COLUMN "forwardedFromFileId" UUID,
    ADD COLUMN "forwardedBySessionId" TEXT,
    ADD COLUMN "forwardedByAgentName" TEXT`);
  await run(`ALTER TABLE "sessionFiles" ADD CONSTRAINT "sessionFiles_source_check" CHECK (
    ("source" = 'agent' AND "path" IS NOT NULL AND char_length("path") BETWEEN 1 AND 4096)
    OR ("source" IN ('user', 'forward') AND "path" IS NULL)
  )`);
  await run(`ALTER TABLE "sessionFiles" ADD CONSTRAINT "sessionFiles_forwardedFrom_fkey"
    FOREIGN KEY ("forwardedFromFileId") REFERENCES "sessionFiles" ("id")
    ON DELETE SET NULL ON UPDATE CASCADE`);
  await run(`ALTER TABLE "sessionFiles" ADD CONSTRAINT "sessionFiles_forward_check" CHECK (
    ("source" = 'forward' AND "forwardedBySessionId" IS NOT NULL AND "forwardedByAgentName" IS NOT NULL)
    OR ("source" <> 'forward' AND "forwardedFromFileId" IS NULL AND "forwardedBySessionId" IS NULL
        AND "forwardedByAgentName" IS NULL)
  )`);
  // serves the SET NULL when an original is deleted
  await run(
    `CREATE INDEX "sessionFiles_forwardedFrom" ON "sessionFiles" ("forwardedFromFileId")
       WHERE "forwardedFromFileId" IS NOT NULL`,
  );
  await run(`DROP INDEX "sessionFiles_unsent"`);
  await run(
    `CREATE INDEX "sessionFiles_unsent" ON "sessionFiles" ("createdAt")
       WHERE "source" IN ('user', 'forward') AND "messageId" IS NULL`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  const run = async (sql: string): Promise<unknown> => sequelize.query(sql, { transaction });
  await run(`DELETE FROM "sessionFiles" WHERE "source" = 'agent'`);
  await run(`DROP INDEX "sessionFiles_unsent"`);
  await run(
    `CREATE INDEX "sessionFiles_unsent" ON "sessionFiles" ("createdAt") WHERE "messageId" IS NULL`,
  );
  // the keys, checks and the index on forwardedFromFileId go with their columns
  await run(`ALTER TABLE "sessionFiles"
    DROP CONSTRAINT "sessionFiles_forward_check",
    DROP CONSTRAINT "sessionFiles_source_check"`);
  await run(`ALTER TABLE "sessionFiles"
    DROP COLUMN "source",
    DROP COLUMN "path",
    DROP COLUMN "forwardedFromFileId",
    DROP COLUMN "forwardedBySessionId",
    DROP COLUMN "forwardedByAgentName"`);
};
