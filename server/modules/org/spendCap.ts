import * as v from 'valibot';
import type { Transaction } from 'sequelize';
import { cents } from '../../../shared/planning/strategic';
import type { OwnerCap } from '../../../shared/planning/strategic';
import { OrgSpendCapPutSchema } from '../../../shared/validation/Org';
import type { OrgSpendCapView } from '../../../shared/validation/Org';
import OrgSettings from '../../database/models/OrgSettings';

/*
 * The owner's spend cap (shared/validation/Org.ts OrgSpendCapPutSchema), stored in the user's
 * orgSettings row (migration 91), which the first PUT creates. No row, or a row from before the cap,
 * reads as 0: nothing may be committed until the owner sets one. Over HTTP only, so only the owner
 * sets it: no hub tool writes it. The planning tool reads it (ownerCap) to refuse a strategic plan
 * whose cap is above it and a round whose cost would take a plan over it.
 */

const viewOf = (row: OrgSettings | null): OrgSpendCapView => ({
  amount: row === null ? 0 : row.spendCapCents / 100,
  currency: row?.spendCapCurrency ?? null,
  period: row?.spendCapPeriod ?? null,
  updatedAt: row === null ? null : row.updatedAt.toISOString(),
});

export const findSpendCap = async (userId: number): Promise<OrgSpendCapView> =>
  viewOf(await OrgSettings.findByPk(userId));

// The whole setting, replacing the stored one. A cap of 0 clears its currency and period.
export const putSpendCap = async (userId: number, input: unknown): Promise<OrgSpendCapView> => {
  const cap = v.parse(OrgSpendCapPutSchema, input);
  const zero = cents(cap.amount) === 0;
  const [row] = await OrgSettings.upsert(
    {
      userId,
      spendCapCents: cents(cap.amount),
      spendCapCurrency: zero ? null : cap.currency,
      spendCapPeriod: zero ? null : cap.period,
    },
    { returning: true },
  );
  return viewOf(row);
};

// The cap the planning checks hold an answer to, read in the caller's transaction when it has one.
export const ownerCap = async (userId: number, transaction?: Transaction): Promise<OwnerCap> => {
  const row = await OrgSettings.findByPk(userId, transaction === undefined ? {} : { transaction });
  const { amount, currency, period } = viewOf(row);
  return { amount, currency, period };
};
