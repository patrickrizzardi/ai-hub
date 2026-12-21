import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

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
