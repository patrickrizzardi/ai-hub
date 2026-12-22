import type { PlanWindow } from '@shared/validation/PlanLimits';
import type { UsageAccount, UsageRangeName } from '@shared/validation/UsageStats';

import { usePlanLimits } from '../../../app/planLimits';
import { chooseAccount } from '../logic/account';
import type { UsageScope } from './queries';
import { readFailure, useUsageAccounts } from './queries';

export interface AccountInView {
  /** Why the accounts could not be read, null while they read or once they have. */
  readonly failed: string | null;
  readonly accounts: ReadonlyArray<UsageAccount>;
  readonly account: UsageAccount | null;
  readonly scope: UsageScope;
  /** The account's own live plan-limit windows (the plan-limits source carries each account's). */
  readonly live: { readonly fiveHour: PlanWindow | null; readonly sevenDay: PlanWindow | null };
}

/**
 * The account the page shows (the one the address wants, else the default) and what every tab reads
 * it with: the account, the range and the zone. Nothing is read until the accounts have been.
 */
export const useAccountInView = (
  wanted: number | null,
  range: UsageRangeName,
  timeZone: string,
): AccountInView => {
  const answer = useUsageAccounts();
  const limits = usePlanLimits().data?.accounts;
  const accounts = answer.data?.accounts ?? [];
  const account = chooseAccount(accounts, wanted);
  const accountId = account === null ? null : account.id;
  const own = limits?.find((one) => one.id === accountId)?.limits ?? null;
  return {
    failed: answer.error === null ? null : readFailure(answer.error),
    accounts,
    account,
    scope: {
      accountId,
      range,
      tz: timeZone,
      ready: answer.isSuccess && answer.isFetchedAfterMount,
    },
    live: { fiveHour: own?.fiveHour ?? null, sevenDay: own?.sevenDay ?? null },
  };
};
