import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * A seat may have several leaders: any number of delegate lines into it, so one agent (a shared
 * tester, say) can sit under two leads and be dispatched by either, in parallel. The up drops
 * orgLines_one_parent, the partial unique index that allowed one delegate line per target seat.
 * What stays: orgLines_ends_kind_key still refuses the same line (same two seats, same kind) twice,
 * the keys still refuse a line to another user's seat, and orgLines_toSeatId (migration 35), a plain
 * index, still serves "who delegates to this seat" and the cascade from a deleted target seat. The
 * line rules that keep the chart a hierarchy (no loop, a leader above the seats it leads) are the
 * checker's (shared/utils/orgChart.ts); no one row can show them, so the database never could.
 *
 * The down recreates the unique index only when no seat has two or more delegate lines into it.
 * When any seat does, it throws, naming how many, and changes nothing: which leader to keep is the
 * owner's choice, so the down never deletes or picks a line on its own. It locks the table first, so
 * a leader drawn while it counts cannot slip in between the count and the index build.
 *
 * Roll back in this order: remove the extra leader lines, run the down, then deploy the older code.
 * The older code assumes one leader per seat (a draw replaces the target's leader, the loop check
 * follows one branch, the chain block names one dispatcher), so it must never meet a seat with two.
 * The migration is also run before the new server starts: the new code draws a second leader, which
 * the index would refuse.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query('DROP INDEX "orgLines_one_parent"', { transaction });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query('LOCK TABLE "orgLines" IN SHARE MODE', { transaction });
  const [{ seats } = { seats: 0 }] = await sequelize.query<{ seats: number }>(
    `SELECT count(*)::int AS "seats" FROM (
       SELECT "toSeatId" FROM "orgLines" WHERE "kind" = 'delegate'
       GROUP BY "toSeatId" HAVING count(*) > 1
     ) AS "several"`,
    { type: QueryTypes.SELECT, transaction },
  );
  if (seats > 0) {
    throw new Error(
      `Cannot roll back migration 49: ${seats} ${seats === 1 ? 'seat has' : 'seats have'} several ` +
        'leaders (more than one delegate line in). Remove the extra delegate lines first, so each ' +
        'seat has one leader at most, then roll back again, and only then deploy the older code.',
    );
  }
  await sequelize.query(
    `CREATE UNIQUE INDEX "orgLines_one_parent" ON "orgLines" ("toSeatId") WHERE "kind" = 'delegate'`,
    { transaction },
  );
};
