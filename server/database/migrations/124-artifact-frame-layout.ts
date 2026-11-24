import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * artifactFrames loses `x` and `y`, the frame's canvas position (migration 123). The viewer is
 * tabs and a side-by-side view now, so nothing reads them. `width` (the side-by-side scale) and
 * `position` (the tab order) stay. Dropping a column drops its CHECK with it
 * (artifactFrames_x_check, artifactFrames_y_check).
 *
 * The down puts both columns back, NOT NULL with their checks. Every frame gets 0 for both:
 * the canvas is gone, so nothing reads the values, and a layout worked out from `position` and
 * `width` would be invented data for a view that no longer exists. It loses each frame's old x and
 * y.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `ALTER TABLE "artifactFrames" DROP COLUMN "x", DROP COLUMN "y"`);
};

export const down = async (transaction: Transaction): Promise<void> => {
  // BETWEEN refuses NaN and the infinities, which sort above every number
  await run(
    transaction,
    `ALTER TABLE "artifactFrames"
       ADD COLUMN "x" DOUBLE PRECISION NOT NULL DEFAULT 0,
       ADD COLUMN "y" DOUBLE PRECISION NOT NULL DEFAULT 0`,
  );
  await run(
    transaction,
    `ALTER TABLE "artifactFrames"
       ALTER COLUMN "x" DROP DEFAULT,
       ALTER COLUMN "y" DROP DEFAULT,
       ADD CONSTRAINT "artifactFrames_x_check" CHECK ("x" BETWEEN -1e300 AND 1e300),
       ADD CONSTRAINT "artifactFrames_y_check" CHECK ("y" BETWEEN -1e300 AND 1e300)`,
  );
};
