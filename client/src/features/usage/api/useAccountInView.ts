import type { PlanWindow } from '@shared/validation/PlanLimits';
import type { UsageAccount, UsageRangeName } from '@shared/validation/UsageStats';

import { usePlanLimits } from '../../../app/planLimits';
import { chooseAccount } from '../logic/account';
import type { UsageScope } from './queries';
import { readFailure, useUsageAccounts } from './queries';

export interface AccountInView {
  readonly failed: string | null;
  readonly accounts: ReadonlyArray<UsageAccount>;
  readonly account: UsageAccount | null;
  readonly scope: UsageScope;
  readonly live: { readonly fiveHour: PlanWindow | null; readonly sevenDay: PlanWindow | null };
}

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
