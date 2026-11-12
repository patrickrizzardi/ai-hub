import type { UsageSummary } from '@shared/validation/UsageStats';
import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactElement } from 'react';

import type { AccountInView } from '../api/useAccountInView';
import { readFailure } from '../api/queries';
import type { TableViews } from '../logic/useTableViews';
import type { UsageAddress } from '../logic/useUsageAddress';
import { Loading, Note } from './Notes';
import { UsageHeader } from './UsageHeader';
import { UsageTiles } from './UsageTiles';
import type { PlanWindow } from '@shared/validation/PlanLimits';

/*
 * What the page hands each tab's view: the address, the account in view and what it reads with, the
 * clock and the zone, whether the page is laid out for a phone, the tables' memory of their search,
 * chip, order and columns, and the two changes every tab makes (another tab, another account).
 */
export interface ViewProps {
  readonly address: UsageAddress;
  readonly place: AccountInView;
  readonly timeZone: string;
  readonly now: number;
  readonly phone: boolean;
  readonly tables: TableViews;
  /** Another account: reads everything again and closes what was open. */
  readonly onAccountChange: (accountId: number) => void;
}

/** The header and the tiles of Spend, or the line saying why they are not there. */
export const SummaryFigures = ({
  summary,
  live,
  timeZone,
  now,
}: {
  readonly summary: UseQueryResult<UsageSummary>;
  readonly live: { readonly fiveHour: PlanWindow | null; readonly sevenDay: PlanWindow | null };
  readonly timeZone: string;
  readonly now: number;
}): ReactElement => {
  if (summary.data === undefined) {
    return summary.error === null ? (
      <Loading label="Loading usage" />
    ) : (
      <Note>{readFailure(summary.error)}</Note>
    );
  }
  return (
    <>
      <UsageHeader summary={summary.data} live={live} timeZone={timeZone} now={now} />
      <UsageTiles summary={summary.data} timeZone={timeZone} />
    </>
  );
};
