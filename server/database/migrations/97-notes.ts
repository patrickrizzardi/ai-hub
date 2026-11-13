import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Agent notes (server/modules/notes/, shared/validation/Note.ts): what an agent wrote down to know
 * again later. Only tables and columns are added; no existing row is read, rewritten or removed.
 *
 *  - notes: one row per note. `agentId` is the agent that owns it; `projectId` null is a global note
 *    and otherwise the one project it belongs to. `share` says who besides the owner sees it: 'none',
 *    'role' (agents holding one of the roles in noteRoles) or 'all' (every agent of the user).
 *    `trigger` is ALWAYS (its header is in the prompt up front) or RELEVANCE (sent when a model
 *    judges it applies). `version` starts at 1 and the module raises it on every write, so an update
 *    made on an out-of-date copy is refused. `lastConfirmedAt` is when the text was last written or
 *    confirmed; `archivedAt` is set by an archive or by the expiry pass past `expiresAt`.
 *    headerTokens (title and readWhen) and contentTokens (title and body) are null until the count
 *    worker measures them; a trigger nulls them in the same statement that changes their text, as
 *    for rules (migration 16), so a count is never older than its text.
 *  - noteRoles: the roles a 'role' note is shared with.
 *  - sessionNoteInjections: the RELEVANCE notes a session has already been sent, one row per session
 *    and note, so a resumed session does not get one twice (as sessionRuleInjections, migration 19).
 *  - projectNoteBudgets: a project's own always-on note budget in tokens, which replaces the
 *    hub-wide one for that project only. No row means the hub-wide budget applies.
 *  - hubSettings.noteBudgetTokens: the hub-wide always-on note budget per agent; null means the
 *    environment variable or the default (shared/validation/HubSettings.ts).
 *
 * Every key carries userId like every key between owned rows, so a note can only name its own
 * user's agent, project and roles, a link only its own user's note and role, and the database
 * refuses a row across users. Deleting an agent deletes its notes (a note has no author left to
 * keep it true), a project its project notes and their budget, a role its links (a 'role' note left
 * with no role is seen by its owner only), a session its injection rows.
 *
 * The down drops everything this adds, and with it every note.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "notes" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
       "agentId" BIGINT NOT NULL,
       "projectId" BIGINT,
       "title" TEXT NOT NULL CHECK (length("title") BETWEEN 1 AND 80),
       "readWhen" TEXT NOT NULL CHECK (length("readWhen") BETWEEN 1 AND 300),
       "body" TEXT NOT NULL CHECK (length("body") >= 1),
       "share" TEXT NOT NULL DEFAULT 'none' CHECK ("share" IN ('none', 'role', 'all')),
       "trigger" TEXT NOT NULL CHECK ("trigger" IN ('ALWAYS', 'RELEVANCE')),
       "expiresAt" TIMESTAMP WITH TIME ZONE,
       "lastConfirmedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "archivedAt" TIMESTAMP WITH TIME ZONE,
       "version" INTEGER NOT NULL DEFAULT 1 CHECK ("version" >= 1),
       "headerTokens" INTEGER CHECK ("headerTokens" >= 0),
       "contentTokens" INTEGER CHECK ("contentTokens" >= 0),
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "notes_id_userId_key" UNIQUE ("id", "userId"),
       CONSTRAINT "notes_agent_fkey" FOREIGN KEY ("agentId", "userId")
         REFERENCES "agents" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "notes_project_fkey" FOREIGN KEY ("projectId", "userId")
         REFERENCES "projects" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
  // "an agent's notes" and the owner's list, and the cascade from agents
  await run(transaction, `CREATE INDEX "notes_agentId_idx" ON "notes" ("agentId")`);
  // "a user's notes": the audience read (notes/audience.ts) and the cascade from users
  await run(transaction, `CREATE INDEX "notes_userId_idx" ON "notes" ("userId")`);
  // "this project's notes" and the cascade from projects
  await run(
    transaction,
    `CREATE INDEX "notes_projectId_idx" ON "notes" ("projectId") WHERE "projectId" IS NOT NULL`,
  );
  // the expiry pass reads only live notes that have a date
  await run(
    transaction,
    `CREATE INDEX "notes_expiresAt_idx" ON "notes" ("expiresAt")
       WHERE "archivedAt" IS NULL AND "expiresAt" IS NOT NULL`,
  );

  await run(
    transaction,
    `CREATE FUNCTION reset_note_token_counts() RETURNS trigger AS $$
     BEGIN
       IF NEW."title" IS DISTINCT FROM OLD."title"
          OR NEW."readWhen" IS DISTINCT FROM OLD."readWhen" THEN
         NEW."headerTokens" := NULL;
       END IF;
       IF NEW."title" IS DISTINCT FROM OLD."title"
          OR NEW."body" IS DISTINCT FROM OLD."body" THEN
         NEW."contentTokens" := NULL;
       END IF;
       RETURN NEW;
     END;
     $$ LANGUAGE plpgsql`,
  );
  await run(
    transaction,
    `CREATE TRIGGER "notes_reset_token_counts" BEFORE UPDATE ON "notes"
       FOR EACH ROW EXECUTE FUNCTION reset_note_token_counts()`,
  );

  await run(
    transaction,
    `CREATE TABLE "noteRoles" (
       "noteId" BIGINT NOT NULL,
       "roleId" BIGINT NOT NULL,
       "userId" BIGINT NOT NULL,
       PRIMARY KEY ("noteId", "roleId"),
       CONSTRAINT "noteRoles_note_fkey" FOREIGN KEY ("noteId", "userId")
         REFERENCES "notes" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "noteRoles_role_fkey" FOREIGN KEY ("roleId", "userId")
         REFERENCES "roles" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
  // serves "the notes shared with this role" and the cascade from roles
  await run(transaction, `CREATE INDEX "noteRoles_roleId_idx" ON "noteRoles" ("roleId")`);

  await run(
    transaction,
    `CREATE TABLE "sessionNoteInjections" (
       "sessionId" UUID NOT NULL,
       "noteId" BIGINT NOT NULL,
       "userId" BIGINT NOT NULL,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       PRIMARY KEY ("sessionId", "noteId"),
       CONSTRAINT "sessionNoteInjections_session_fkey" FOREIGN KEY ("sessionId", "userId")
         REFERENCES "sessions" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "sessionNoteInjections_note_fkey" FOREIGN KEY ("noteId", "userId")
         REFERENCES "notes" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
  // serves the cascade from notes
  await run(
    transaction,
    `CREATE INDEX "sessionNoteInjections_noteId_idx" ON "sessionNoteInjections" ("noteId")`,
  );

  await run(
    transaction,
    `CREATE TABLE "projectNoteBudgets" (
       "projectId" BIGINT PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "tokens" INTEGER NOT NULL CHECK ("tokens" >= 0),
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "projectNoteBudgets_project_fkey" FOREIGN KEY ("projectId", "userId")
         REFERENCES "projects" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );

  await run(transaction, `ALTER TABLE "hubSettings" ADD COLUMN "noteBudgetTokens" INTEGER`);
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `ALTER TABLE "hubSettings" DROP COLUMN "noteBudgetTokens"`);
  await run(transaction, `DROP TABLE "projectNoteBudgets"`);
  await run(transaction, `DROP TABLE "sessionNoteInjections"`);
  await run(transaction, `DROP TABLE "noteRoles"`);
  await run(transaction, `DROP INDEX "notes_userId_idx"`);
  await run(transaction, `DROP TABLE "notes"`);
  await run(transaction, `DROP FUNCTION reset_note_token_counts()`);
};
