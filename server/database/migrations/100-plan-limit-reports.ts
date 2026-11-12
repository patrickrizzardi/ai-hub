import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The history of the Claude plan's usage windows (modules/claude/planLimitHistory.ts writes it, in
 * recordReport, which modules/claude/planLimits.ts calls with each report, and reads it). accounts.planLimits keeps only the latest report;
 * this table keeps one row each time a window's figures change, which is what the Usage page's
 * tokens-per-1% estimate learns from.
 *
 * planLimitReports: one window's figures as one report gave them. `window` is fiveHour or sevenDay,
 * `percent` the whole-number share of the window used (0 to 100), `resetsAt` when the window resets
 * (null when the CLI did not say), `measuredAt` when the hub read the report. Deleting an account
 * deletes its reports.
 *
 * Only adds: one table and its index, with no backfill (no history exists to copy). The down drops
 * it, and every report with it.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "planLimitReports" (
       "id" BIGSERIAL PRIMARY KEY,
       "accountId" BIGINT NOT NULL
         REFERENCES "accounts" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
       "window" TEXT NOT NULL,
       "percent" INTEGER NOT NULL,
       "resetsAt" TIMESTAMP WITH TIME ZONE,
       "measuredAt" TIMESTAMP WITH TIME ZONE NOT NULL,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "planLimitReports_window_check" CHECK ("window" IN ('fiveHour', 'sevenDay')),
       CONSTRAINT "planLimitReports_percent_check" CHECK ("percent" BETWEEN 0 AND 100)
     )`,
  );
  // an account's newest report per window (the recorder), its samples (the estimator), and the
  // cascade delete
  await run(
    transaction,
    `CREATE INDEX "planLimitReports_account_window_measured"
       ON "planLimitReports" ("accountId", "window", "measuredAt")`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, 'DROP TABLE "planLimitReports"');
};
