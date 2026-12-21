import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * A note's projects as a set (server/modules/notes/, shared/validation/Note.ts). `noteProjects`
 * holds one row per project a note applies to: no row is a global note, one row is a note of one
 * project (what `notes.projectId` held), several rows are a note of several projects. The column
 * is moved into the table and dropped, so the set is the only place a note's projects live.
 *
 * Every key carries userId like noteRoles (migration 97), so a note can only name its own user's
 * projects, and deleting a note removes its links. Deleting a project removes its links and, by
 * the trigger `projects_delete_their_notes`, the notes that applied to no other project: a note
 * of one project is deleted with it as before (migration 97), never left to read as a global one.
 * A note of several projects stays, with the projects it has left.
 *
 * Down: `notes.projectId` comes back holding the note's project when it has one, and the lowest
 * project id of the set when it has several, so a rollback narrows a note and never widens it to
 * every project. The other projects of a set are lost, which the step declares.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "noteProjects" (
       "noteId" BIGINT NOT NULL,
       "projectId" BIGINT NOT NULL,
       "userId" BIGINT NOT NULL,
       PRIMARY KEY ("noteId", "projectId"),
       CONSTRAINT "noteProjects_note_fkey" FOREIGN KEY ("noteId", "userId")
         REFERENCES "notes" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "noteProjects_project_fkey" FOREIGN KEY ("projectId", "userId")
         REFERENCES "projects" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
  // serves "the notes of this project" and the cascade from projects
  await run(
    transaction,
    `CREATE INDEX "noteProjects_projectId_idx" ON "noteProjects" ("projectId")`,
  );
  await run(
    transaction,
    `INSERT INTO "noteProjects" ("noteId", "projectId", "userId")
       SELECT "id", "projectId", "userId" FROM "notes" WHERE "projectId" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE FUNCTION delete_notes_of_deleted_project() RETURNS trigger AS $$
     BEGIN
       DELETE FROM "notes" AS note
        WHERE note."userId" = OLD."userId"
          AND EXISTS (
            SELECT 1 FROM "noteProjects" AS link
             WHERE link."noteId" = note."id" AND link."projectId" = OLD."id")
          AND NOT EXISTS (
            SELECT 1 FROM "noteProjects" AS other
             WHERE other."noteId" = note."id" AND other."projectId" <> OLD."id");
       RETURN OLD;
     END;
     $$ LANGUAGE plpgsql`,
  );
  await run(
    transaction,
    `CREATE TRIGGER "projects_delete_their_notes" BEFORE DELETE ON "projects"
       FOR EACH ROW EXECUTE FUNCTION delete_notes_of_deleted_project()`,
  );
  await run(transaction, `ALTER TABLE "notes" DROP CONSTRAINT "notes_project_fkey"`);
  await run(transaction, `DROP INDEX "notes_projectId_idx"`);
  await run(transaction, `ALTER TABLE "notes" DROP COLUMN "projectId"`);
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `DROP TRIGGER "projects_delete_their_notes" ON "projects"`);
  await run(transaction, `DROP FUNCTION delete_notes_of_deleted_project()`);
  await run(transaction, `ALTER TABLE "notes" ADD COLUMN "projectId" BIGINT`);
  await run(
    transaction,
    `UPDATE "notes" SET "projectId" = lowest."projectId"
       FROM (SELECT "noteId", min("projectId") AS "projectId" FROM "noteProjects" GROUP BY "noteId")
         AS lowest
      WHERE lowest."noteId" = "notes"."id"`,
  );
  await run(
    transaction,
    `ALTER TABLE "notes" ADD CONSTRAINT "notes_project_fkey" FOREIGN KEY ("projectId", "userId")
       REFERENCES "projects" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE`,
  );
  await run(
    transaction,
    `CREATE INDEX "notes_projectId_idx" ON "notes" ("projectId") WHERE "projectId" IS NOT NULL`,
  );
  await run(transaction, `DROP TABLE "noteProjects"`);
};
