import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Account from '../../database/models/Account';
import { LibraryError } from '../library/errors';
import type { UsageAccounts } from '../../../shared/validation/UsageStats';
import { WEEK, newestReset, weeklyWindowStart } from './range';

/*
 * Which account the Usage page counts (shared/validation/UsageStats.ts, "The account"), and the
 * accounts its switch offers.
 */

/**
 * The account a read counts: the one named, which must be the user's (another user's, or none, is
 * a 404, the same answer for both), or with none named the user's default account, null when the
 * user has none.
 */
export const usageAccountId = async (
  userId: number,
  named: number | undefined,
): Promise<number | null> => {
  const account = await Account.findOne({
    where: named === undefined ? { userId, isDefault: true } : { id: named, userId },
    attributes: ['id'],
  });
  if (account === null && named !== undefined) {
    throw new LibraryError('No such account', 'notFound');
  }
  return account === null ? null : Number(account.id);
};

interface AccountRow {
  id: string;
  name: string;
  isDefault: boolean;
  resetsAt: Date | null;
}

/** Every account of the user, oldest first, with when its current weekly window ends at `now`. */
export const usageAccounts = async (userId: number, now: Date): Promise<UsageAccounts> => {
  const rows = await sequelize.query<AccountRow>(
    `SELECT a."id", a."name", a."isDefault",
            ${newestReset('a."id"', '$2::timestamptz')} AS "resetsAt"
       FROM "accounts" a
      WHERE a."userId" = $1
      ORDER BY a."id"`,
    { bind: [userId, now.toISOString()], type: QueryTypes.SELECT },
  );
  return {
    accounts: rows.map(({ id, name, isDefault, resetsAt }) => ({
      id: Number(id),
      name,
      isDefault,
      weekResetsAt:
        resetsAt === null
          ? null
          : new Date(weeklyWindowStart(resetsAt, now).getTime() + WEEK).toISOString(),
    })),
  };
};
