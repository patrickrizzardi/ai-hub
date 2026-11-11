import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Account from '../../database/models/Account';
import { planLimitsOf, sameWindows } from '../../../shared/validation/PlanLimits';
import type { AccountPlanLimits, PlanLimits } from '../../../shared/validation/PlanLimits';
import { publishRowUpdated } from '../library/rowUpdated';
import { recordReport } from './planLimitHistory';

/*
 * The Claude plan's usage windows for the top bar's meters (shared/validation/PlanLimits.ts). A
 * run's stream carries a rate_limit_event on every API request (execute.ts readStream hands each
 * one here); the account's row keeps the latest figures, and a change is pushed to the account's
 * owner as a `planLimits` rowUpdated. A report with the same figures as the stored one writes and
 * pushes nothing, so a run of many requests costs one write at most per change.
 *
 * Nothing here can fail a run: the write happens in the background, and a failure is logged with
 * the account id and dropped; the next report tries again. Reports are written one after another
 * per process, so an older report never lands after a newer one.
 *
 * Each report is also handed to the history (planLimitHistory.ts), which keeps one row per change
 * of a window's figures for the Usage page's tokens-per-1% estimate. It runs after the account's
 * write in the same queue, and fails on its own: a failed history write leaves the account's figures
 * and push as they were, and the other way round.
 */

let queue: Promise<void> = Promise.resolve();

const store = async (accountId: number, limits: PlanLimits): Promise<void> => {
  const account = await Account.findByPk(accountId);
  if (account === null || sameWindows(account.planLimits, limits)) return;
  await account.update({ planLimits: limits });
  publishRowUpdated(account.userId, {
    type: 'rowUpdated',
    kind: 'planLimits',
    row: limits,
    accountId: account.id,
  });
};

/** Records one rate_limit_event's info for the account a run is billed to. */
export const notePlanLimits = (accountId: number, info: unknown): void => {
  const limits = planLimitsOf(info, new Date());
  if (limits === null) return;
  queue = queue
    .then(async () => store(accountId, limits))
    .catch((error: unknown) => {
      console.error(`Recording plan limits for account ${accountId} failed`, error);
    })
    .then(async () => recordReport(accountId, limits))
    .catch((error: unknown) => {
      console.error(`Recording plan limit history for account ${accountId} failed`, error);
    });
};

/** Waits for the reports noted so far to be written; for tests. */
export const planLimitsSettled = async (): Promise<void> => queue;

/** Each of the user's accounts with its own latest report, oldest account first. */
export const findAccountPlanLimits = async (userId: number): Promise<Array<AccountPlanLimits>> =>
  (
    await Account.findAll({
      where: { userId },
      attributes: ['id', 'name', 'isDefault', 'planLimits'],
      order: [['id', 'ASC']],
    })
  ).map(({ id, name, isDefault, planLimits }) => ({ id, name, isDefault, limits: planLimits }));

/** The newest report among the user's accounts, or null when no run has reported one yet. */
export const findPlanLimits = async (userId: number): Promise<PlanLimits | null> => {
  const [row] = await sequelize.query<{ planLimits: PlanLimits }>(
    `SELECT "planLimits" FROM "accounts"
     WHERE "userId" = $1 AND "planLimits" IS NOT NULL
     ORDER BY "planLimits"->>'measuredAt' DESC LIMIT 1`,
    { bind: [userId], type: QueryTypes.SELECT },
  );
  return row?.planLimits ?? null;
};
