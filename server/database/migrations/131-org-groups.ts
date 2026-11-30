import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Org chart groups (shared/validation/Org.ts): a named box the Design view draws round some seats.
 * Cosmetic only: nothing that tells an agent anything, grants a tool or draws a line reads it.
 *
 *  - orgGroups: one row per group, owned by a user. The name is trimmed text of 1 to 60 characters,
 *    unique per user ignoring case (a unique index over lower(name)). Deleting the user deletes
 *    their groups.
 *  - orgSeats.groupId: the seat's group, null for none; a seat is in at most one. The key carries
 *    userId, as the rest of the chart's keys do, so a seat cannot join another user's group, and
 *    deleting a group sets groupId to null on its seats (the column list keeps userId, which is
 *    NOT NULL, out of the SET NULL).
 *
 * The up changes no row that exists: every seat starts ungrouped. The down drops the column and the
 * table, and with them every group and every seat's membership; seats and lines are not touched.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `CREATE TABLE "orgGroups" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
       "name" TEXT NOT NULL,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "orgGroups_id_userId_key" UNIQUE ("id", "userId"),
       CONSTRAINT "orgGroups_name_check"
         CHECK ("name" = btrim("name") AND char_length("name") BETWEEN 1 AND 60)
     )`,
    { transaction },
  );
  await sequelize.query(
    `CREATE UNIQUE INDEX "orgGroups_userId_lowerName" ON "orgGroups" ("userId", lower("name"))`,
    { transaction },
  );
  await sequelize.query(`ALTER TABLE "orgSeats" ADD COLUMN "groupId" BIGINT`, { transaction });
  await sequelize.query(
    `ALTER TABLE "orgSeats" ADD CONSTRAINT "orgSeats_group_fkey"
       FOREIGN KEY ("groupId", "userId") REFERENCES "orgGroups" ("id", "userId")
       ON DELETE SET NULL ("groupId") ON UPDATE CASCADE`,
    { transaction },
  );
  // Serves "the seats of a group" and the key's delete.
  await sequelize.query(`CREATE INDEX "orgSeats_groupId" ON "orgSeats" ("groupId")`, {
    transaction,
  });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "orgSeats" DROP COLUMN "groupId"`, { transaction });
  await sequelize.query('DROP TABLE "orgGroups"', { transaction });
};
