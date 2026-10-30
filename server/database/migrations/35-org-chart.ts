import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The org chart (shared/validation/Org.ts): which agent definitions may dispatch which, and who
 * may consult whom. The hub reads it to decide what an agent's hub tools may reach
 * (modules/sessions/hubOps.ts).
 *
 * orgSeats: an agent definition placed in the chart, one seat per definition. The owner is the
 * chart's root and has no row: a seat that no delegate line points at sits directly under the
 * owner. maxRunning caps how many sessions of the definition may run at once when an agent
 * dispatches it (null, the default, is no cap); x and y are where the editor last drew the seat,
 * null until it has been placed. The key to agents carries userId, so a seat can only hold its own
 * user's agent, and deleting the agent deletes its seat and, through the lines' keys, its lines.
 *
 * orgLines: a line from one seat to another. kind 'delegate' sends work down the chart; 'consult'
 * is a question line in any direction. backBrief is the delegate line's startup back brief switch,
 * off by default and never set on a consult line. What the database refuses on its own: a line
 * from a seat to itself, the same line twice (same ends, same kind), a second delegate line into
 * one seat (one parent per definition), a back brief on a consult line, and a line between two
 * users' seats (both keys carry userId). A loop of delegate lines needs the whole chart to see, so
 * modules/org/org.ts checks it, holding a per-user lock across the check and the write.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `CREATE TABLE "orgSeats" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "agentId" BIGINT NOT NULL,
       "maxRunning" INTEGER CHECK ("maxRunning" >= 1),
       "x" DOUBLE PRECISION,
       "y" DOUBLE PRECISION,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "orgSeats_agentId_key" UNIQUE ("agentId"),
       CONSTRAINT "orgSeats_id_userId_key" UNIQUE ("id", "userId"),
       CONSTRAINT "orgSeats_agent_fkey" FOREIGN KEY ("agentId", "userId")
         REFERENCES "agents" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
    { transaction },
  );
  // Serves "a user's chart".
  await sequelize.query(`CREATE INDEX "orgSeats_userId" ON "orgSeats" ("userId")`, {
    transaction,
  });
  await sequelize.query(
    `CREATE TABLE "orgLines" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "fromSeatId" BIGINT NOT NULL,
       "toSeatId" BIGINT NOT NULL,
       "kind" TEXT NOT NULL CHECK ("kind" IN ('delegate', 'consult')),
       "backBrief" BOOLEAN NOT NULL DEFAULT false,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "orgLines_from_fkey" FOREIGN KEY ("fromSeatId", "userId")
         REFERENCES "orgSeats" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "orgLines_to_fkey" FOREIGN KEY ("toSeatId", "userId")
         REFERENCES "orgSeats" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "orgLines_not_self_check" CHECK ("fromSeatId" <> "toSeatId"),
       CONSTRAINT "orgLines_backBrief_check" CHECK (NOT "backBrief" OR "kind" = 'delegate'),
       CONSTRAINT "orgLines_ends_kind_key" UNIQUE ("fromSeatId", "toSeatId", "kind")
     )`,
    { transaction },
  );
  // One parent per seat; also serves "who delegates to this seat".
  await sequelize.query(
    `CREATE UNIQUE INDEX "orgLines_one_parent" ON "orgLines" ("toSeatId") WHERE "kind" = 'delegate'`,
    { transaction },
  );
  // Serves "a user's chart", and the cascade from a deleted seat at the line's far end.
  await sequelize.query(`CREATE INDEX "orgLines_userId" ON "orgLines" ("userId")`, {
    transaction,
  });
  await sequelize.query(`CREATE INDEX "orgLines_toSeatId" ON "orgLines" ("toSeatId")`, {
    transaction,
  });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query('DROP TABLE "orgLines"', { transaction });
  await sequelize.query('DROP TABLE "orgSeats"', { transaction });
};
