import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * orgOwnerLines: a line from the chart's owner (the user, who has no seat) to one seat, drawn in
 * the editor from the You node (shared/validation/Org.ts). A seat with an owner line is told who it
 * reports to (modules/claude/context/lineContext.ts, the owner block); the line changes only that
 * text. Nothing the hub enforces reads it: reach, granted hub tools, the one-delegator rule and the
 * loop check read orgLines alone, and the owner can start any agent from the panel whether or not
 * its seat has an owner line.
 *
 * A table of its own because orgLines cannot hold an owner end: its fromSeatId is NOT NULL, and the
 * delegate reach, the parent rule and the loop check read every orgLines row as a line between two
 * seats, so an owner row there would have to be filtered out of each of them.
 *
 * What the database refuses on its own: a second owner line to one seat (UNIQUE seatId), and a line
 * under one user to another user's seat (the key to orgSeats carries userId, as orgLines' keys do).
 * Deleting the seat, or the agent that holds it, deletes its owner line through that key. The down
 * migration drops the table, and with it every owner line; seats and seat-to-seat lines are not
 * touched.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `CREATE TABLE "orgOwnerLines" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "seatId" BIGINT NOT NULL,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "orgOwnerLines_seatId_key" UNIQUE ("seatId"),
       CONSTRAINT "orgOwnerLines_seat_fkey" FOREIGN KEY ("seatId", "userId")
         REFERENCES "orgSeats" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
    { transaction },
  );
  // Serves "a user's chart".
  await sequelize.query(`CREATE INDEX "orgOwnerLines_userId" ON "orgOwnerLines" ("userId")`, {
    transaction,
  });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query('DROP TABLE "orgOwnerLines"', { transaction });
};
