import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * A fourth door verdict, notReady: the project is missing something auto-merge needs (modules/
 * doorVerdict/readiness.ts), so its pull requests wait with no review asked of the owner. The
 * database check on "prDoorVerdicts"."verdict" gains the value. The down maps every notReady row to
 * needsChief, the verdict an older hub gave a pull request that stopped for the owner, before it
 * narrows the check again.
 */

const CHECK = 'prDoorVerdicts_verdict_check';

const checkOf = (values: ReadonlyArray<string>): string =>
  `CHECK ("verdict" IN (${values.map((value) => `'${value}'`).join(', ')}))`;

const replaceCheck = async (
  transaction: Transaction,
  values: ReadonlyArray<string>,
): Promise<void> => {
  await sequelize.query(`ALTER TABLE "prDoorVerdicts" DROP CONSTRAINT "${CHECK}"`, { transaction });
  await sequelize.query(
    `ALTER TABLE "prDoorVerdicts" ADD CONSTRAINT "${CHECK}" ${checkOf(values)}`,
    { transaction },
  );
};

export const up = async (transaction: Transaction): Promise<void> => {
  await replaceCheck(transaction, ['needsChief', 'wouldAutoMerge', 'noProof', 'notReady']);
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `UPDATE "prDoorVerdicts" SET "verdict" = 'needsChief' WHERE "verdict" = 'notReady'`,
    { transaction },
  );
  await replaceCheck(transaction, ['needsChief', 'wouldAutoMerge', 'noProof']);
};
